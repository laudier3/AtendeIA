// ─── Lógica de negócio do callback Google (sem cookies/rotas) ─────
// Testável em integração com banco REAL. Regras (spec):
//   - identificador interno = `sub` do OIDC (`User.googleId @unique`)
//     — NUNCA apenas o e-mail;
//   - usuário existente pelo googleId → login direto (nunca duplica);
//   - e-mail já cadastrado E confirmado localmente → vincula o Google
//     (o dono comprovou o e-mail; Google verificou de novo) e loga;
//   - e-mail cadastrado SEM confirmação local → conflito honesto (não
//     vinculamos: pré-registro de terceiro não pode capturar o login);
//   - nada encontrado → cria usuário + empresa (STARTER, OWNER) como
//     no cadastro normal.

import { prisma } from '@smartatende/database';

import { createTenantWithUniqueSlug } from '@/lib/tenants';
import type { GoogleUserInfo } from '@/lib/auth/google';

export type GoogleLoginOutcome =
  | {
      kind: 'logged-in';
      userId: string;
      /** Tenant para auditoria/boas-vindas (primeira empresa do usuário). */
      tenantId: string;
      /** true = conta criada agora (fluxo de cadastro via Google). */
      created: boolean;
    }
  | { kind: 'email-conflict' }
  | { kind: 'blocked' };

/** Login/cadastro via Google. Lança em falha de infra (rota → ?google=interno). */
export async function loginWithGoogleUser(info: GoogleUserInfo): Promise<GoogleLoginOutcome> {
  const byGoogle = await prisma.user.findUnique({
    where: { googleId: info.sub },
    include: { tenants: { take: 1, orderBy: { joinedAt: 'asc' } } },
  });
  if (byGoogle) {
    // Bloqueio pelo admin vale também para o login via Google (spec §5).
    if (byGoogle.blockedAt) return { kind: 'blocked' };
    return {
      kind: 'logged-in',
      userId: byGoogle.id,
      tenantId: byGoogle.tenants[0]?.tenantId ?? '',
      created: false,
    };
  }

  const byEmail = await prisma.user.findUnique({
    where: { email: info.email },
    include: { tenants: { take: 1, orderBy: { joinedAt: 'asc' } } },
  });
  if (byEmail) {
    // Anti-hijack: só vincular o Google a uma conta cujo e-mail foi
    // confirmado dentro do próprio sistema (dono comprovado).
    if (!byEmail.emailVerifiedAt) return { kind: 'email-conflict' };
    if (byEmail.blockedAt) return { kind: 'blocked' };

    await prisma.user.update({ where: { id: byEmail.id }, data: { googleId: info.sub } });
    return {
      kind: 'logged-in',
      userId: byEmail.id,
      tenantId: byEmail.tenants[0]?.tenantId ?? '',
      created: false,
    };
  }

  // Cadastro novo: usuário + empresa + papel OWNER numa transação. O
  // e-mail vem verificado pelo Google (emailVerifiedAt = agora).
  const starter = await prisma.plan.findUnique({ where: { code: 'STARTER' } });
  if (!starter) throw new Error('Plano STARTER ausente no banco.');

  const displayName = info.name || info.email;
  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name: displayName.slice(0, 120),
        email: info.email,
        googleId: info.sub,
        emailVerifiedAt: new Date(),
      },
    });
    const tenant = await createTenantWithUniqueSlug(
      tx,
      `Empresa de ${displayName}`.slice(0, 120),
      starter.id,
    );
    await tx.userTenant.create({ data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' } });
    return { userId: user.id, tenantId: tenant.id };
  });

  return { kind: 'logged-in', ...created, created: true };
}

/**
 * Vincula a conta Google ao usuário logado (perfil). `taken` = o sub já
 * está vinculado a OUTRO usuário (googleId é único GLOBAL) — nunca
 * desvincular de lá nem duplicar aqui.
 */
export async function linkGoogleToUser(
  userId: string,
  info: GoogleUserInfo,
): Promise<'linked' | 'taken'> {
  const existing = await prisma.user.findUnique({ where: { googleId: info.sub } });
  if (existing) return existing.id === userId ? 'linked' : 'taken';
  await prisma.user.update({ where: { id: userId }, data: { googleId: info.sub } });
  return 'linked';
}
