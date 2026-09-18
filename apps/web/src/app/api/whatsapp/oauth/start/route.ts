// ─── Início do OAuth "Entrar com Facebook" (Fase 9) ───────────────
// O botão do painel aponta para cá: valida sessão + papel + credenciais
// do app ANTES de ir à Meta e devolve um redirect para o dialog do
// Facebook com o state CSRF criado NA HORA (nunca em render cacheado de
// server component). Redirects sempre absolutos via APP_URL (atrás do
// nginx o request.url é o host interno).

import { NextResponse } from 'next/server';

import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { metaAppCredentials } from '@/lib/whatsapp/meta-app';
import { buildMetaOAuthUrl, createOAuthState } from '@/lib/whatsapp/oauth';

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
  if (!canManageTenant(user.tenant.role)) {
    return redirectTo('/painel/integracoes?oauth=erro&motivo=permissao');
  }

  const credentials = metaAppCredentials();
  const authSecret = process.env.AUTH_SECRET;
  if (!credentials || !authSecret) {
    return redirectTo('/painel/integracoes?oauth=erro&motivo=config');
  }

  const state = createOAuthState(authSecret);
  const oauthUrl = buildMetaOAuthUrl({
    appId: credentials.appId,
    // Precisa bater EXATAMENTE com o registrado em "Valid OAuth Redirect
    // URIs" no app da Meta (senão erro 191 na troca do code).
    redirectUri: `${oauthBase()}/api/whatsapp/oauth/callback`,
    state,
  });
  return NextResponse.redirect(oauthUrl, 307);
}
