import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
// Import relativo de propósito: o proxy é compilado isoladamente pelo
// Next e este arquivo também é importado por testes (vitest).
import { SESSION_COOKIE } from './lib/session-cookie';

/**
 * Cabeçalhos de segurança aplicados em toda resposta.
 *
 * CSP com 'unsafe-inline' porque o React Server Components injeta scripts
 * inline — nonces entram como hardening na Fase 11. Em DESENVOLVIMENTO o
 * React precisa de eval() para callstacks de debug (o next dev quebra sem
 * 'unsafe-eval'); o build de produção NUNCA carrega esse valor. Apenas
 * assets do Next ficam fora do matcher; /api/health e /api/ready RECEBEM
 * os headers (o E2E os verifica). O Cloudflare Web Analytics injeta um
 * beacon (beacon.min.js) nas páginas atrás do proxy — sem a allowlist, o
 * navegador bloqueia o script e enche o console de erros de CSP. O
 * checkout EMBUTIDO da Stripe (Fase 10) precisa de js.stripe.com no
 * script-src (o loadStripe injeta o script na página) e no frame-src (o
 * formulário de pagamento vive num iframe desse domínio) — sem essas
 * allowlists o botão de assinar abre o dialog mas o cartão nunca aparece.
 * A gestão de cartões (Fase 11, PaymentElement + SetupIntent) fala com
 * api.stripe.com no connect-src (m/r.stripe.com são telemetria/risco do
 * stripe.js — mantém o console limpo) e o 3DS pode abrir iframe de
 * hooks.stripe.com. O vídeo de integração do WhatsApp (aba Integrações)
 * embute um vídeo oficial da Meta via youtube-nocookie.com — sem o
 * domínio no frame-src o iframe nunca carrega.
 */
const DEV_ONLY_EVAL = process.env.NODE_ENV !== 'production' ? " 'unsafe-eval'" : '';

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // Browsers ignoram HSTS recebido via HTTP (dev local) — em produção o
  // tráfego chega HTTPS via Cloudflare e o header passa a valer. Sem
  // includeSubDomains de propósito: o domínio não tem subdomínios HTTPS.
  'Strict-Transport-Security': 'max-age=31536000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-DNS-Prefetch-Control': 'off',
  'Content-Security-Policy': [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://js.stripe.com${DEV_ONLY_EVAL}`,
    "style-src 'self' 'unsafe-inline'",
    // `https:` é scheme-source: autoriza <img> de QUALQUER host https — a
    // foto do profissional POR LINK (módulo de fotos, out/2026) e as
    // imagens OG de prévia de links vêm de hosts arbitrários escolhidos
    // pelo dono do tenant. Restrito a img-src: imagem não executa código
    // (SVG em <img> é inerte) e o Referrer-Policy acima já é
    // strict-origin-when-cross-origin. http:// segue bloqueado por mixed
    // content + ausência de `http:` na diretiva.
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self' https://cloudflareinsights.com https://api.stripe.com https://m.stripe.network https://r.stripe.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-src 'self' https://js.stripe.com https://checkout.stripe.com https://hooks.stripe.com https://www.youtube-nocookie.com",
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
  const redirectTo = getAuthRedirect(request.nextUrl.pathname, request.cookies.has(SESSION_COOKIE));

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
