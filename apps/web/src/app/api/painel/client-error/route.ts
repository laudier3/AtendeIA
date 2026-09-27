import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * Diagnóstico: o global-error do client envia o erro do navegador para cá
 * e ele cai no log do servidor (docker logs smartatende-web-1) — erro de
 * render no browser não aparece lá por padrão. Sessão validada (sem sessão
 * → 401, nada é logado) e payload truncado — a cadência é ditada pelos
 * erros reais do app.
 */
export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }

  console.error('[painel-client-error]', JSON.stringify(body).slice(0, 4000));
  return NextResponse.json({ ok: true });
}
