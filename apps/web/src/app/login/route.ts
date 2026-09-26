import { NextResponse } from 'next/server';

/**
 * Alias público do login: /login → /entrar (rota canônica), preservando
 * a query (?confirmacao=ok|invalida, ?google=...) para os desfechos que a
 * página /entrar já renderiza. Existe para que links externos (ex.: a
 * confirmação de e-mail) possam usar a URL amigável https://smartatende.com/login.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  return NextResponse.redirect(new URL(`/entrar${url.search}`, url));
}
