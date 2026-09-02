import 'server-only';

import { cookies } from 'next/headers';

import { PLAN_MODAL_COOKIE, SESSION_TTL_SECONDS } from './session-cookie';

/**
 * Lembrete de plano no login: tenants SEM assinatura ativa veem o modal
 * a cada novo login até adquirirem um plano. O dismiss é um cookie
 * httpOnly com a mesma vida da sessão — apagado no logout (actions/auth)
 * e também setado ao iniciar o checkout (o usuário já está resolvendo).
 */

function modalCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  };
}

export async function isPlansModalDismissed(): Promise<boolean> {
  const cookieStore = await cookies();
  return cookieStore.has(PLAN_MODAL_COOKIE);
}

export async function setPlansModalDismissed(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(PLAN_MODAL_COOKIE, '1', modalCookieOptions());
}

export async function clearPlansModalDismissed(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(PLAN_MODAL_COOKIE);
}
