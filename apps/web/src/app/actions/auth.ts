'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { hashPassword, prisma, verifyPassword } from '@smartatende/database';
import { loginSchema, registerSchema } from '@smartatende/validation';
import { attributeReferralOnSignup } from '@/lib/affiliate/affiliate-core';
import { REFERRAL_COOKIE } from '@/lib/affiliate/referral-cookie';
import { createSession, destroySession, getClientIp, getCurrentUser } from '@/lib/auth';
import { getBaseUrl, isMailerConfigured } from '@/lib/email/config';
import { isLoginBlocked, sendVerificationEmail } from '@/lib/email/flows';
import { sendEmail } from '@/lib/email/service';
import { clearPlansModalDismissed } from '@/lib/plan-modal';
import { syncThemeCookieOnLogin } from '@/lib/theme';
import { createTenantWithUniqueSlug } from '@/lib/tenants';
import {
  AuthRateLimitError,
  checkAuthRateLimit,
  recordAuthFailure,
  resetAuthFailures,
} from '@/lib/rate-limit';

/**
 * Server Actions de autenticação (Fase 2 + Fase 8): registro, login e
 * logout. A Fase 8 acrescenta o gate de confirmação de e-mail (spec §5)
 * com degradação honesta: sem mailer configurado o fluxo antigo segue
 * intacto; com mailer, o cadastro não abre sessão até o clique no link.
 *
 * Zod valida na borda; o rate limit do Redis protege contra brute force;
 * a sessão é criada no banco e o cookie é httpOnly (spec §5/§6/§30).
 * `redirect()` sempre FORA de try/catch (contrato do Next 16).
 */

export type AuthFormState = {
  errors?: {
    name?: string[];
    email?: string[];
    password?: string[];
    companyName?: string[];
  };
  message?: string;
  /** Login bloqueado pelo gate de confirmação de e-mail. */
  requiresEmailVerification?: boolean;
};

const GENERIC_LOGIN_ERROR = 'E-mail ou senha inválidos.';

export async function registerAction(
  planCode: string | undefined,
  _prevState: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = registerSchema.safeParse({
    name: formData.get('name'),
    email: formData.get('email'),
    password: formData.get('password'),
    companyName: formData.get('companyName'),
  });

  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  const { name, email, password, companyName } = parsed.data;
  const ip = await getClientIp();

  try {
    await checkAuthRateLimit('register', email, ip);
  } catch (error) {
    if (error instanceof AuthRateLimitError) return { message: error.message };
    throw error;
  }

  // Plano sempre resolvido no banco (nunca confiar no código da URL).
  const plan = planCode ? await prisma.plan.findUnique({ where: { code: planCode } }) : null;
  const chosenPlan = plan ?? (await prisma.plan.findUnique({ where: { code: 'STARTER' } }));
  if (!chosenPlan) {
    return {
      message: 'Não foi possível carregar os planos no momento. Tente novamente em instantes.',
    };
  }

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    return { errors: { email: ['Este e-mail já está cadastrado. Entre em vez disso.'] } };
  }

  let userId = '';
  let tenantId = '';
  try {
    const passwordHash = await hashPassword(password);
    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { name, email, passwordHash } });
      const tenant = await createTenantWithUniqueSlug(tx, companyName, chosenPlan.id);
      await tx.userTenant.create({ data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' } });
      await tx.auditLog.create({
        data: { action: 'user.register', userId: user.id, tenantId: tenant.id, ip },
      });
      return { userId: user.id, tenantId: tenant.id };
    });

    await resetAuthFailures('register', email, ip);
    userId = result.userId;
    tenantId = result.tenantId;
  } catch (error) {
    // Inclui corrida de e-mail único (P2002) — mensagem única para o
    // usuário, mas o erro REAL fica no log do servidor (nunca silencioso).
    console.error('[auth] falha ao registrar usuário:', error);
    return { message: 'Não foi possível criar sua conta. Tente novamente em instantes.' };
  }

  // Atribuição de indicação (spec §13/§15): afiliado vem SÓ do cookie
  // assinado lido aqui no servidor — nunca de campo do formulário. Falha
  // de atribuição é silenciosa e nunca bloqueia o cadastro.
  const authSecret = process.env.AUTH_SECRET;
  const cookieStore = await cookies();
  const referralCookie = cookieStore.get(REFERRAL_COOKIE)?.value ?? null;
  if (authSecret && referralCookie) {
    await attributeReferralOnSignup({
      userId,
      tenantId,
      cookieValue: referralCookie,
      authSecret,
    }).catch((error: unknown) => {
      console.error('[affiliate] falha na atribuição de indicação:', error);
    });
  }
  // Indicação consumida (ou inválida): o cookie sai do navegador — outro
  // cadastro no mesmo browser não herda a atribuição por acidente.
  cookieStore.delete(REFERRAL_COOKIE);

  // Boas-vindas nos DOIS caminhos: com mailer ausente vira NOT_CONFIGURED
  // no EmailLog (estado honesto); o envio nunca bloqueia o cadastro.
  void sendEmail({
    template: 'welcome',
    data: { name, panelLink: `${getBaseUrl()}/painel` },
    to: email,
    tenantId,
    userId,
  });

  if (isMailerConfigured()) {
    // Gate de confirmação (spec §5): SEM sessão — o login só abre após o
    // clique no link. Reenvio disponível na página de verificação.
    void sendVerificationEmail({ userId, name, email, tenantId });
    redirect(`/verificar-email?email=${encodeURIComponent(email)}`);
  }

  await createSession(userId);
  redirect('/painel');
}

export async function loginAction(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = loginSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  });

  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  const { email, password } = parsed.data;
  const ip = await getClientIp();

  try {
    await checkAuthRateLimit('login', email, ip);
  } catch (error) {
    if (error instanceof AuthRateLimitError) return { message: error.message };
    throw error;
  }

  const user = await prisma.user.findUnique({
    where: { email },
    include: { tenants: { select: { role: true } } },
  });

  // Mesma resposta para usuário inexistente e senha errada: não revela
  // quais e-mails estão cadastrados.
  if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, password))) {
    await recordAuthFailure('login', email, ip);
    return { message: GENERIC_LOGIN_ERROR };
  }

  // Bloqueio pelo admin (spec §5): nem senha correta reabre a conta.
  if (user.blockedAt) {
    await prisma.auditLog.create({ data: { action: 'user.login_blocked', userId: user.id, ip } });
    return { message: 'Esta conta foi bloqueada. Entre em contato com o suporte.' };
  }

  // Gate de confirmação de e-mail (Fase 8, spec §5): só bloqueia com o
  // mailer configurado — sem Resend o login segue como antes (degradação
  // honesta). Senha correta não registra falha; audit/sessão só depois.
  if (isLoginBlocked(user)) {
    return {
      message: 'Confirme seu e-mail antes de entrar. Se não recebeu o link, reenvie abaixo.',
      requiresEmailVerification: true,
    };
  }

  await prisma.auditLog.create({ data: { action: 'user.login', userId: user.id, ip } });
  await resetAuthFailures('login', email, ip);
  await createSession(user.id);
  await syncThemeCookieOnLogin(user.id);

  // Super admin entra direto na área administrativa; usuário só-profissional
  // (todas as memberships PROFESSIONAL, spec de evolução §6) entra na área
  // individual — nunca no painel da empresa.
  const isProfessionalOnly =
    user.tenants.length > 0 &&
    user.tenants.every((membership) => membership.role === 'PROFESSIONAL');
  redirect(
    user.globalRole === 'SUPER_ADMIN' ? '/admin' : isProfessionalOnly ? '/profissional' : '/painel',
  );
}

export async function logoutAction(): Promise<void> {
  const current = await getCurrentUser();
  if (current) {
    await prisma.auditLog.create({
      data: { action: 'user.logout', userId: current.id, tenantId: current.tenant.id },
    });
  }
  await destroySession();
  // Próximo login volta a lembrar dos planos (modal por login).
  await clearPlansModalDismissed();

  redirect('/');
}
