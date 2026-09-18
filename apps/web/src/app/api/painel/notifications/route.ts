import { NextResponse } from 'next/server';

import { getUnreadConversations } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * Feed de não lidas para o polling do sino (header do painel).
 *
 * Sem rate limit próprio de propósito: é a MESMA query barata que o
 * layout do /painel já executa a cada render (filtro por tenantId
 * servido por índice, take 10), a sessão é validada ANTES da query e a
 * cadência é ditada pelo intervalo do client (15s) — além do limit_req
 * global do nginx (10 r/s na API). Se a Fase 4 gerar volume, reavaliar
 * com um limite por usuário como o do chat de IA.
 */
export async function GET(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  const unread = await getUnreadConversations(user.tenant.id, 10);
  return NextResponse.json({ unread });
}
