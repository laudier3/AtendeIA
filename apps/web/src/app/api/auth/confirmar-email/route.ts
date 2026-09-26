import { NextResponse } from 'next/server';
import { confirmEmailVerification } from '@/lib/email/flows';

/**
 * GET público que consome o token do link de confirmação de e-mail e
 * redireciona para /login (alias → /entrar) com o desfecho
 * (?confirmacao=ok|invalida). Token single-use (spec §5): reabrir o link
 * cai em "invalida".
 *
 * NextResponse.redirect (e não redirect()): o redirect() lança e exige
 * try/catch ausente aqui — a resposta HTTP é o contrato desta rota.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get('token') ?? '';

  const result = await confirmEmailVerification(token);
  const target = new URL(`/login?confirmacao=${result === 'ok' ? 'ok' : 'invalida'}`, request.url);
  return NextResponse.redirect(target);
}
