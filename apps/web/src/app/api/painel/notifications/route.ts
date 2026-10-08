import { NextResponse } from 'next/server';

import { getUnreadConversations } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { getUnreadNotifications, markAllNotificationsRead } from '@/lib/notifications-core';
import { markAllUnreadConversationsRead } from '@/lib/whatsapp/conversation-core';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';

export const dynamic = 'force-dynamic';

/**
 * Feed de não lidas para o polling do sino (header do painel): conversas
 * UNREAD/AWAITING_HUMAN/HUMAN_ACTIVE + notificações do sistema
 * (agendamentos feitos pela IA). Devolve as duas listas — o client soma
 * os totais no badge.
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

  const [unread, notifications] = await Promise.all([
    getUnreadConversations(user.tenant.id, 10),
    getUnreadNotifications(user.tenant.id, 10),
  ]);
  return NextResponse.json({ unread, notifications });
}

/**
 * Marcar como lida ao VISUALIZAR o sino (abrir o dropdown): todas as
 * conversas UNREAD do tenant transicionam para OPEN (AWAITING_HUMAN e
 * HUMAN_ACTIVE persistem — exigem ação humana) e TODAS as notificações
 * do sistema são marcadas como lidas. Devolve as listas frescas para o
 * client aplicar sem esperar o polling.
 *
 * Sem rate limit próprio de propósito: cadência ditada pelo gesto do
 * usuário (abrir o sino), mesmo custo barato do GET e limit_req global
 * do nginx.
 */
export async function POST(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  await Promise.all([
    markAllUnreadConversationsRead(user.tenant.id),
    markAllNotificationsRead(user.tenant.id),
  ]);
  // Tempo real: outras abas do painel refazem o feed do sino na hora
  // (o próprio client aplica a resposta deste POST sem esperar o SSE).
  await publishConversationEvent({ tenantId: user.tenant.id, type: 'notification' });
  const [unread, notifications] = await Promise.all([
    getUnreadConversations(user.tenant.id, 10),
    getUnreadNotifications(user.tenant.id, 10),
  ]);
  return NextResponse.json({ unread, notifications });
}
