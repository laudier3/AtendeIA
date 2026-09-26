import { NextResponse } from 'next/server';

import { getBaseUrl } from '@/lib/email/config';

/**
 * Alias público do login: /login → /entrar (rota canônica), preservando
 * a query (?confirmacao=ok|invalida, ?google=...) para os desfechos que a
 * página /entrar já renderiza. Existe para que links externos (ex.: a
 * confirmação de e-mail) possam usar a URL amigável https://smartatende.com/login.
 *
 * Origem do redirect vem do APP_URL (getBaseUrl), NÃO do request.url:
 * atrás do nginx o Host visto pelo Next é interno (0.0.0.0:3000) e o
 * redirect sairia com a URL de dentro do container, inalcançável pelo
 * cliente. request.url fica só como fallback (ambientes sem APP_URL).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = getBaseUrl() || url.origin;
  return NextResponse.redirect(new URL(`/entrar${url.search}`, origin));
}
