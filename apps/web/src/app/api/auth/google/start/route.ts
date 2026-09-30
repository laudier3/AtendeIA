// ─── Início do login/cadastro com Google ──────────────────────────
// O botão "Continuar com Google" do /entrar e do /registrar aponta para
// cá: sem sessão exigida (é justamente o login/cadastro). Credenciais
// ausentes → banner honesto no /entrar (o botão nem aparece quando não
// configurado). O state CSRF nasce NA HORA (nunca em render cacheado),
// com mode 'login'. O payload extra do state carrega o plano escolhido
// (?plano=CODE do registrar) e a página de origem para os redirects de
// erro (fluxo=registrar → /registrar; senão /entrar) — o código nunca é
// confiado; o plano é revalidado no banco pelo callback.

import { NextRequest, NextResponse } from 'next/server';

import { buildGoogleOAuthUrl, googleOAuthCredentials } from '@/lib/auth/google';
import { createOAuthState } from '@/lib/oauth-state';

export const dynamic = 'force-dynamic';

/** Códigos de plano aceitos na URL (mesmo padrão do ref de afiliado). */
const PLAN_CODE_RE = /^[A-Za-z0-9_-]{1,64}$/;

function baseUrl(): string {
  return process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '';
}

function oauthBase(): string {
  return baseUrl().replace(/\/+$/, '');
}

function redirectTo(path: string): NextResponse {
  const response = NextResponse.redirect(`${oauthBase()}${path}`);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  // Prefetch do Next (Link com RSC: _rsc na URL ou header de prefetch do
  // router): não é o clique do usuário — responde vazio, sem criar state
  // nem redirecionar (o redirect para o Google seria bloqueado pela CSP
  // e poluiria o console). O botão já usa prefetch={false}; isto é
  // defesa em profundidade caso outro link aponte para cá.
  if (
    request.nextUrl.searchParams.has('_rsc') ||
    request.headers.get('next-router-prefetch') === '1'
  ) {
    return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }

  const credentials = googleOAuthCredentials();
  const authSecret = process.env.AUTH_SECRET;

  // Página de origem para erros e volta do plano (valores FIXOS).
  const fluxo = request.nextUrl.searchParams.get('fluxo');
  const redirectBase = fluxo === 'registrar' ? '/registrar' : '/entrar';
  const rawPlan = request.nextUrl.searchParams.get('plano');
  const planCode = rawPlan && PLAN_CODE_RE.test(rawPlan) ? rawPlan : undefined;

  if (!credentials || !authSecret) {
    return redirectTo(`${redirectBase}?google=config${planCode ? `&plano=${planCode}` : ''}`);
  }

  const state = createOAuthState(authSecret, { mode: 'login', redirectBase, planCode });
  const oauthUrl = buildGoogleOAuthUrl({
    clientId: credentials.clientId,
    // Precisa bater EXATAMENTE com o "Authorized redirect URIs" do
    // OAuth client no Google Cloud Console.
    redirectUri: `${oauthBase()}/api/auth/google/callback`,
    state,
  });
  return NextResponse.redirect(oauthUrl, 307);
}
