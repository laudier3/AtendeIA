import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
// Import relativo de propósito: o proxy é compilado isoladamente pelo
// Next e este arquivo também é importado por testes (vitest).
import { SESSION_COOKIE } from './lib/session-cookie';

/**
 * Cabeçalhos de segurança aplicados em toda resposta.
 *
 * CSP com 'unsafe-inline' porque o React Server Components injeta scripts
 * inline — nonces entram como hardening na Fase 11. Apenas assets do
 * Next ficam fora do matcher; /api/health e /api/ready RECEBEM os
 * headers (o E2E os verifica).
 */
export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-DNS-Prefetch-Control': 'off',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

/** Aplica o conjunto completo de headers de segurança numa resposta. */
export function applySecurityHeaders(response: Response): Response {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  return response;
}

/**
 * Checagem OTIMISTA de autenticação no proxy: apenas a PRESENÇA do
 * cookie, sem consulta ao banco (guia oficial de auth do Next 16).
 *
 * A validação segura da sessão acontece sempre no servidor
 * (getCurrentUser) — este redirect é só conveniência de rota.
 *
 * Só uma direção: /painel sem cookie → /entrar. As páginas /entrar e
 * /registrar checam a sessão NO SERVIDOR (getCurrentUser → /painel):
 * um cookie inválido cai em /entrar e para, sem loop de redirect.
 * Retorna o destino do redirect, ou null para seguir.
 */
export function getAuthRedirect(pathname: string, hasSessionCookie: boolean): string | null {
  const isProtected = pathname === '/painel' || pathname.startsWith('/painel/');
  if (isProtected && !hasSessionCookie) return '/entrar';
  return null;
}

export function proxy(request: NextRequest) {
  const redirectTo = getAuthRedirect(
    request.nextUrl.pathname,
    request.cookies.has(SESSION_COOKIE),
  );

  if (redirectTo) {
    const url = request.nextUrl.clone();
    url.pathname = redirectTo;
    url.search = '';
    return applySecurityHeaders(NextResponse.redirect(url));
  }

  return applySecurityHeaders(NextResponse.next({ request }));
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
