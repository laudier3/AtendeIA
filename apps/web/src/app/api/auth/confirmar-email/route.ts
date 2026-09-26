import { NextResponse } from 'next/server';
import { confirmEmailVerification } from '@/lib/email/flows';
import { getBaseUrl } from '@/lib/email/config';

/**
 * GET público que consome o token do link de confirmação de e-mail e
 * redireciona para /login (alias → /entrar) com o desfecho
 * (?confirmacao=ok|invalida). Token single-use (spec §5): reabrir o link
 * cai em "invalida".
 *
 * NextResponse.redirect (e não redirect()): o redirect() lança e exige
 * try/catch ausente aqui — a resposta HTTP é o contrato desta rota.
 * Origem do APP_URL (getBaseUrl) idem /login: request.url atrás do nginx
 * carrega o host interno do container.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get('token') ?? '';

  const result = await confirmEmailVerification(token);
  const origin = getBaseUrl() || new URL(request.url).origin;
  const target = new URL(`/login?confirmacao=${result === 'ok' ? 'ok' : 'invalida'}`, origin);
  return NextResponse.redirect(target);
}
