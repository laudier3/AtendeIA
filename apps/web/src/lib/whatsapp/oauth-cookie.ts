// ─── Cookie do fluxo OAuth "Entrar com Facebook" (Fase 9) ─────────
// Único ponto que importa next/headers (mockável nos testes — padrão do
// repo: nunca mockar next/headers direto). Guarda o payload ENCRIPTADO
// (token long-lived + números descobertos, AES-GCM com AUTH_SECRET) por
// 10 min enquanto o cliente escolhe o número no picker. httpOnly: o
// browser nunca enxerga o valor; sameSite lax: o callback chega via
// redirect da Meta e o cookie acompanha as requisições do painel.

import 'server-only';

import { cookies } from 'next/headers';

export const WA_OAUTH_COOKIE = 'wa_oauth';

/** Tempo de vida do cookie (segundos) — espelha OAUTH_COOKIE_TTL_MS. */
export const WA_OAUTH_COOKIE_MAX_AGE = 10 * 60;

function oauthCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/painel/integracoes',
    maxAge: WA_OAUTH_COOKIE_MAX_AGE,
  };
}

export async function setOAuthCookie(value: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(WA_OAUTH_COOKIE, value, oauthCookieOptions());
}

export async function getOAuthCookie(): Promise<string | undefined> {
  const cookieStore = await cookies();
  return cookieStore.get(WA_OAUTH_COOKIE)?.value;
}

export async function clearOAuthCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(WA_OAUTH_COOKIE);
}
