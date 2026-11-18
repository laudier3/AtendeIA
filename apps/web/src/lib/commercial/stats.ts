// ─── KPIs da Inteligência Comercial (números REAIS do banco) ───────
// Nada de valores fictícios: cada KPI é uma query do banco do tenant.
// "Vendas/receita atribuídas" só conta pagamentos com contactId vinculado
// (hoje raro em produção — zero honesto até o vínculo existir no fluxo).

import { prisma } from '@smartatende/database';

export type CommercialStats = {
  totalContacts: number;
  newContacts: number;
  hot: number;
  warm: number;
  cold: number;
  inFollowUp: number;
  recoverable: number;
  followUpsSent: number;
  converted: number;
  conversionRate: number | null;
  attributedSales: number;
  attributedRevenueCents: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Estatísticas do período (default 30 dias) — todas escopadas por tenant.
 */
export async function getCommercialStats(
  tenantId: string,
  input: { days?: number; now?: Date } = {},
): Promise<CommercialStats> {
  const days = input.days ?? 30;
  const now = input.now ?? new Date();
  const from = new Date(now.getTime() - days * DAY_MS);

  const [
    totalContacts,
    newContacts,
    hot,
    warm,
    cold,
    inFollowUp,
    recoverable,
    followUpsSent,
    convertedEvents,
    attributed,
  ] = await Promise.all([
    prisma.contact.count({ where: { tenantId } }),
    prisma.contact.count({ where: { tenantId, createdAt: { gte: from } } }),
    prisma.contact.count({ where: { tenantId, temperature: 'HOT' } }),
    prisma.contact.count({ where: { tenantId, temperature: 'WARM' } }),
    prisma.contact.count({ where: { tenantId, temperature: 'COLD' } }),
    prisma.followUp.count({
      where: { tenantId, status: { in: ['DRAFT', 'APPROVED', 'SENDING', 'SENT'] } },
    }),
    prisma.contact.count({ where: { tenantId, commercialStage: 'RECOVERABLE' } }),
    prisma.followUp.count({ where: { tenantId, status: 'SENT', sentAt: { gte: from } } }),
    prisma.contactStageEvent.count({
      where: { tenantId, toStage: 'CLIENT', createdAt: { gte: from } },
    }),
    prisma.payment.aggregate({
      where: { tenantId, contactId: { not: null }, status: 'PAID', paidAt: { gte: from } },
      _count: { _all: true },
      _sum: { amountCents: true },
    }),
  ]);

  return {
    totalContacts,
    newContacts,
    hot,
    warm,
    cold,
    inFollowUp,
    recoverable,
    followUpsSent,
    converted: convertedEvents,
    conversionRate:
      newContacts > 0 ? Math.min(1, Math.round((convertedEvents / newContacts) * 100) / 100) : null,
    attributedSales: attributed._count._all,
    attributedRevenueCents: attributed._sum.amountCents ?? 0,
  };
}

export type TimelineItem =
  | {
      kind: 'message';
      id: string;
      conversationId: string;
      at: Date;
      direction: 'INBOUND' | 'OUTBOUND';
      body: string;
    }
  | {
      kind: 'appointment';
      id: string;
      at: Date;
      serviceName: string | null;
      date: string;
      startMinutes: number;
      status: string;
    }
  | {
      kind: 'payment';
      id: string;
      at: Date;
      amountCents: number;
      status: string;
    }
  | {
      kind: 'followup';
      id: string;
      at: Date;
      followUpStatus: string;
      strategy: string;
    }
  | {
      kind: 'qualification';
      id: string;
      at: Date;
      temperature: string;
      score: number;
      justification: string;
    };

/** Linha do tempo 360° do contato (mensagens + agenda + pagamentos +
 * follow-ups + qualificações) — tudo tenant-scoped. */
export async function getContactTimeline(
  tenantId: string,
  contactId: string,
  limit = 30,
): Promise<TimelineItem[]> {
  const [messages, appointments, payments, followUps, qualifications] = await Promise.all([
    prisma.message.findMany({
      where: { deletedAt: null, conversation: { tenantId, contactId, deletedAt: null } },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, conversationId: true, createdAt: true, direction: true, body: true },
    }),
    prisma.appointment.findMany({
      where: { tenantId, contactId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        createdAt: true,
        service: { select: { name: true } },
        date: true,
        startMinutes: true,
        status: true,
      },
    }),
    prisma.payment.findMany({
      where: { tenantId, contactId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, createdAt: true, amountCents: true, status: true },
    }),
    prisma.followUp.findMany({
      where: { tenantId, contactId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, createdAt: true, status: true, strategy: true },
    }),
    prisma.contactQualification.findMany({
      where: { tenantId, contactId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, createdAt: true, temperature: true, score: true, justification: true },
    }),
  ]);

  const items: TimelineItem[] = [
    ...messages.map((message): TimelineItem => ({
      kind: 'message',
      id: message.id,
      conversationId: message.conversationId,
      at: message.createdAt,
      direction: message.direction,
      body: message.body,
    })),
    ...appointments.map((appointment): TimelineItem => ({
      kind: 'appointment',
      id: appointment.id,
      at: appointment.createdAt,
      serviceName: appointment.service?.name ?? null,
      date: appointment.date,
      startMinutes: appointment.startMinutes,
      status: appointment.status,
    })),
    ...payments.map((payment): TimelineItem => ({
      kind: 'payment',
      id: payment.id,
      at: payment.createdAt,
      amountCents: payment.amountCents,
      status: payment.status,
    })),
    ...followUps.map((followUp): TimelineItem => ({
      kind: 'followup',
      id: followUp.id,
      at: followUp.createdAt,
      followUpStatus: followUp.status,
      strategy: followUp.strategy,
    })),
    ...qualifications.map((qualification): TimelineItem => ({
      kind: 'qualification',
      id: qualification.id,
      at: qualification.createdAt,
      temperature: qualification.temperature,
      score: qualification.score,
      justification: qualification.justification,
    })),
  ];

  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}
