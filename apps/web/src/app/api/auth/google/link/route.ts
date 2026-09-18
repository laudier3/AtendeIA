// ─── Vinculação da conta Google ao usuário logado ─────────────────
// Requer sessão válida ANTES de ir ao Google (senão nem state existe).
// O state carrega o userId; o callback revalida contra a sessão do
// cookie na volta (defesa em profundidade). prompt=select_account para
// o usuário escolher a conta certa (nunca vincular a errada no automático).

import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { buildGoogleOAuthUrl, googleOAuthCredentials } from '@/lib/auth/google';
import { createOAuthState } from '@/lib/oauth-state';

export const dynamic = 'force-dynamic';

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

export async function GET(): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) return redirectTo('/entrar');

  const credentials = googleOAuthCredentials();
  const authSecret = process.env.AUTH_SECRET;
  if (!credentials || !authSecret) {
    return redirectTo('/painel/configuracoes?google=config');
  }

  const state = createOAuthState(authSecret, { mode: 'link', userId: user.id });
  const oauthUrl = buildGoogleOAuthUrl({
    clientId: credentials.clientId,
    redirectUri: `${oauthBase()}/api/auth/google/callback`,
    state,
    promptSelectAccount: true,
  });
  return NextResponse.redirect(oauthUrl, 307);
}
