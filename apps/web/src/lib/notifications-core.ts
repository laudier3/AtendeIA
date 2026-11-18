// ─── Notificações do sino que NÃO são conversas ──────────────────
// O sino sempre listou conversas UNREAD/AWAITING_HUMAN (lib/analytics.ts
// getUnreadConversations). Este módulo adiciona a fonte de eventos de
// sistema (hoje: agendamento feito pela IA) — lida ao ABRIR o sino, junto
// com as conversas (mesmo contrato de markAllUnreadConversationsRead).

import { prisma } from '@smartatende/database';

export type UnreadAppNotification = {
  id: string;
  kind:
    | 'APPOINTMENT_BOOKED'
    | 'PROFESSIONAL_REQUEST'
    | 'PRECHART_ERROR'
    | 'FOLLOWUP_PENDING_APPROVAL'
    | 'PLAN_PENDING_APPROVAL';
  title: string;
  body: string;
  /** Rota de origem (ex.: /painel/agenda). */
  link: string | null;
  createdAt: Date;
};

/** Notificações não lidas do tenant, mais recentes primeiro. */
export async function getUnreadNotifications(
  tenantId: string,
  limit = 10,
): Promise<UnreadAppNotification[]> {
  return prisma.notification.findMany({
    where: { tenantId, readAt: null },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: { id: true, kind: true, title: true, body: true, link: true, createdAt: true },
  });
}

/** Contagem de notificações não lidas (badge próprio do item Agenda). */
export async function getUnreadNotificationCount(tenantId: string): Promise<number> {
  return prisma.notification.count({ where: { tenantId, readAt: null } });
}

/** Abrir o sino = ler tudo: marca TODAS as notificações como lidas.
 * updateMany condicional = atômico; corrida com notificação nova é
 * resolvida pelo where (a nova prevalece). */
export async function markAllNotificationsRead(tenantId: string): Promise<number> {
  const updated = await prisma.notification.updateMany({
    where: { tenantId, readAt: null },
    data: { readAt: new Date() },
  });
  return updated.count;
}
