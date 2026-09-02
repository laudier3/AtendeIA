'use server';

import { randomBytes } from 'node:crypto';
import { redirect } from 'next/navigation';
import { hashPassword, prisma, verifyPassword } from '@atendeia/database';
import { loginSchema, registerSchema } from '@atendeia/validation';
import { createSession, destroySession, getClientIp, getCurrentUser } from '@/lib/auth';
import { clearPlansModalDismissed } from '@/lib/plan-modal';
import {
  AuthRateLimitError,
  checkAuthRateLimit,
  recordAuthFailure,
  resetAuthFailures,
} from '@/lib/rate-limit';

/**
 * Server Actions de autenticação (Fase 2): registro, login e logout.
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
};

const GENERIC_LOGIN_ERROR = 'E-mail ou senha inválidos.';

/** Deriva um slug de URL do nome (sem acentos, minúsculo, hífens). */
function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Cria uma empresa (tenant) com slug único, anexando sufixo em conflito. */
async function createTenantWithUniqueSlug(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  companyName: string,
  planId: string,
): Promise<{ id: string; slug: string }> {
  const base = slugify(companyName) || `empresa-${randomBytes(3).toString('hex')}`;
  let slug = base;

  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await tx.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (!existing) {
      return tx.tenant.create({ data: { slug, name: companyName, planId } });
    }
    slug = `${base.slice(0, 54)}-${randomBytes(3).toString('hex')}`;
  }

  throw new Error('Não foi possível gerar um identificador único para a empresa.');
}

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

  try {
    const passwordHash = await hashPassword(password);
    const userId = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { name, email, passwordHash } });
      const tenant = await createTenantWithUniqueSlug(tx, companyName, chosenPlan.id);
      await tx.userTenant.create({ data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' } });
      await tx.auditLog.create({
        data: { action: 'user.register', userId: user.id, tenantId: tenant.id, ip },
      });
      return user.id;
    });

    await resetAuthFailures('register', email, ip);
    await createSession(userId);
  } catch (error) {
    // Inclui corrida de e-mail único (P2002) — mensagem única para o
    // usuário, mas o erro REAL fica no log do servidor (nunca silencioso).
    console.error('[auth] falha ao registrar usuário:', error);
    return { message: 'Não foi possível criar sua conta. Tente novamente em instantes.' };
  }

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

  const user = await prisma.user.findUnique({ where: { email } });

  // Mesma resposta para usuário inexistente e senha errada: não revela
  // quais e-mails estão cadastrados.
  if (!user?.passwordHash || !(await verifyPassword(user.passwordHash, password))) {
    await recordAuthFailure('login', email, ip);
    return { message: GENERIC_LOGIN_ERROR };
  }

  await prisma.auditLog.create({ data: { action: 'user.login', userId: user.id, ip } });
  await resetAuthFailures('login', email, ip);
  await createSession(user.id);

  redirect('/painel');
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
