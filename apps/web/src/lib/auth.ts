import 'server-only';

import { createHash, randomBytes } from 'node:crypto';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { prisma } from '@smartatende/database';
import { SESSION_COOKIE, SESSION_TTL_SECONDS } from './session-cookie';

export { SESSION_COOKIE, SESSION_TTL_SECONDS };

/**
 * Sessões de banco com cookie httpOnly (spec §6).
 *
 * O cookie guarda um token aleatório de 32 bytes; o banco guarda apenas o
 * SHA-256 dele. Revogar no logout e expirar apagam a linha de verdade —
 * um token vazado para de funcionar assim que a sessão é revogada.
 */

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  /** Foto do perfil (`/uploads/avatars/…`) — o ícone do usuário a usa. */
  avatarUrl: string | null;
  /**
   * Papel GLOBAL do usuário (fora do tenant). `SUPER_ADMIN` habilita a
   * área /admin — nunca confiar só no frontend; as APIs revalidam.
   */
  globalRole: 'SUPER_ADMIN' | null;
  tenant: {
    id: string;
    slug: string;
    name: string;
    role: string;
    plan: {
      code: string;
      name: string;
      priceCents: number;
      limits: Record<string, number>;
    };
  };
};

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  };
}

/**
 * Cria a sessão no banco e seta o cookie. Chamada apenas por Server
 * Actions (cookies só podem ser escritos lá).
 */
export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);

  await prisma.session.create({
    data: { tokenHash: hashToken(token), userId, expiresAt },
  });

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, sessionCookieOptions());
}

/** Remove o token da sessão atual (se houver) e apaga o cookie. */
export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;

  if (token) {
    await prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } });
    cookieStore.delete(SESSION_COOKIE);
  }
}

/**
 * Sessão atual válida: usuário + primeiro tenant (papel e plano reais
 * do banco). Memoizada por request via React cache.
 *
 * A verificação segura acontece AQUI, sempre — o proxy só faz checagem
 * otimista de presença do cookie e nunca é a barreira de autorização.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      user: {
        include: {
          tenants: { include: { tenant: { include: { plan: true } } } },
        },
      },
    },
  });

  // Sessão inexistente, expirada ou cookie órfão → sem usuário.
  if (!session || session.expiresAt.getTime() <= Date.now()) {
    if (session) {
      // Limpeza lazy de sessões expiradas.
      await prisma.session.deleteMany({ where: { tokenHash: session.tokenHash } });
    }
    return null;
  }

  const user = session.user;

  // Usuário bloqueado pelo admin: sessão morre na hora (spec §5 — bloqueio
  // é imediato em qualquer página, sem esperar o cookie expirar).
  if (user.blockedAt) {
    await prisma.session.deleteMany({ where: { tokenHash: session.tokenHash } });
    return null;
  }

  const membership = user.tenants[0];
  if (!membership) return null;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    avatarUrl: user.avatarUrl,
    globalRole: user.globalRole as 'SUPER_ADMIN' | null,
    tenant: {
      id: membership.tenant.id,
      slug: membership.tenant.slug,
      name: membership.tenant.name,
      role: membership.role,
      plan: {
        code: membership.tenant.plan.code,
        name: membership.tenant.plan.name,
        priceCents: membership.tenant.plan.priceCents,
        limits: membership.tenant.plan.limits as Record<string, number>,
      },
    },
  };
});

/**
 * IP do cliente para rate limit e auditoria. Em produção, o request chega
 * via proxy (nginx) — `x-forwarded-for` é a fonte; primeiro IP da cadeia.
 */
export async function getClientIp(): Promise<string> {
  const { headers } = await import('next/headers');
  const headerList = await headers();
  const forwarded = headerList.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return headerList.get('x-real-ip') ?? 'unknown';
}
