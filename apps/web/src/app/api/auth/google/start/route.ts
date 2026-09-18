// ─── Início do login com Google ───────────────────────────────────
// O botão "Continuar com Google" do /entrar aponta para cá: sem sessão
// exigida (é justamente o login). Credenciais ausentes → banner honesto
// no /entrar (o botão nem aparece quando não configurado). O state CSRF
// nasce NA HORA (nunca em render cacheado), com mode 'login'.

import { NextResponse } from 'next/server';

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
  const credentials = googleOAuthCredentials();
  const authSecret = process.env.AUTH_SECRET;
  if (!credentials || !authSecret) return redirectTo('/entrar?google=config');

  const state = createOAuthState(authSecret, { mode: 'login' });
  const oauthUrl = buildGoogleOAuthUrl({
    clientId: credentials.clientId,
    // Precisa bater EXATAMENTE com o "Authorized redirect URIs" do
    // OAuth client no Google Cloud Console.
    redirectUri: `${oauthBase()}/api/auth/google/callback`,
    state,
  });
  return NextResponse.redirect(oauthUrl, 307);
}
