import 'server-only';

import { prisma } from '@smartatende/database';
import type { FeedbackCategory, FeedbackPriority, FeedbackStatus } from '@/lib/feedback/labels';

/**
 * Camada de dados do sistema de feedback — SERVER-ONLY. O envio é do
 * usuário autenticado do painel (clientes do SaaS); a triagem é do
 * SUPER_ADMIN em /admin/feedback. Toda transição administrativa grava
 * AuditLog (ator + feedback + status anterior/novo — nunca conteúdo
 * sensível) e o registro NUNCA é apagado (histórico do produto).
 */

export const FEEDBACK_STATUS_CHANGE_ACTION = 'admin.feedback_status_changed';
export const FEEDBACK_PRIORITY_CHANGE_ACTION = 'admin.feedback_priority_changed';

// ─── Envio (painel) ──────────────────────────────────────────────────────

export async function createFeedback(input: {
  userId: string;
  tenantId: string;
  category: FeedbackCategory;
  title: string;
  description: string;
  priority?: FeedbackPriority | undefined;
  satisfaction?: number | undefined;
  sourcePage?: string | undefined;
}) {
  return prisma.feedback.create({
    data: {
      userId: input.userId,
      tenantId: input.tenantId,
      category: input.category,
      title: input.title,
      description: input.description,
      priority: input.priority ?? 'MEDIUM',
      satisfaction: input.satisfaction ?? null,
      sourcePage: input.sourcePage || null,
    },
    select: { id: true },
  });
}

// ─── Triagem (admin) ─────────────────────────────────────────────────────

export type AdminFeedbackRow = {
  id: string;
  title: string;
  category: FeedbackCategory;
  priority: FeedbackPriority;
  status: FeedbackStatus;
  satisfaction: number | null;
  sourcePage: string | null;
  createdAt: Date;
  lastStatusChangedAt: Date | null;
  user: { name: string; email: string } | null;
  tenant: { name: string } | null;
};

const PERIOD_FILTERS = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
} as const;

export async function listAdminFeedback(input: {
  page: number;
  pageSize: number;
  q?: string | undefined;
  category?: FeedbackCategory | undefined;
  status?: FeedbackStatus | undefined;
  period?: '7d' | '30d' | '90d' | undefined;
}): Promise<{ total: number; rows: AdminFeedbackRow[] }> {
  const periodDays = input.period ? PERIOD_FILTERS[input.period] : undefined;
  const where = {
    ...(input.category ? { category: input.category } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(periodDays
      ? { createdAt: { gte: new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000) } }
      : {}),
    ...(input.q
      ? {
          OR: [
            { title: { contains: input.q, mode: 'insensitive' as const } },
            { description: { contains: input.q, mode: 'insensitive' as const } },
            { user: { name: { contains: input.q, mode: 'insensitive' as const } } },
            { user: { email: { contains: input.q, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.feedback.count({ where }),
    prisma.feedback.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
      select: {
        id: true,
        title: true,
        category: true,
        priority: true,
        status: true,
        satisfaction: true,
        sourcePage: true,
        createdAt: true,
        lastStatusChangedAt: true,
        user: { select: { name: true, email: true } },
        tenant: { select: { name: true } },
      },
    }),
  ]);

  return { total, rows };
}

export async function getAdminFeedbackDetail(feedbackId: string) {
  return prisma.feedback.findUnique({
    where: { id: feedbackId },
    select: {
      id: true,
      title: true,
      description: true,
      category: true,
      priority: true,
      status: true,
      satisfaction: true,
      sourcePage: true,
      createdAt: true,
      lastStatusChangedAt: true,
      lastStatusChangedBy: { select: { name: true } },
      user: { select: { id: true, name: true, email: true } },
      tenant: { select: { id: true, name: true, slug: true } },
    },
  });
}

export type AdminFeedbackAuditEvent = {
  action: string;
  at: Date;
  admin: { name: string } | null;
  previous: string | null;
  next: string | null;
};

/**
 * Histórico de triagem do feedback vindo do AuditLog existente (spec §31):
 * transições de status/prioridade gravadas com metadata { feedbackId,
 * previous*, new* }. A leitura busca as últimas entradas das DUAS actions e
 * filtra em memória pelo feedbackId — volume de triagens é baixo por
 * natureza e o cap mantém a consulta barata.
 */
export async function listFeedbackAuditEvents(
  feedbackId: string,
  cap = 500,
): Promise<AdminFeedbackAuditEvent[]> {
  const rows = await prisma.auditLog.findMany({
    where: {
      action: { in: [FEEDBACK_STATUS_CHANGE_ACTION, FEEDBACK_PRIORITY_CHANGE_ACTION] },
    },
    orderBy: { createdAt: 'desc' },
    take: cap,
    select: { action: true, createdAt: true, metadata: true, user: { select: { name: true } } },
  });

  return rows
    .filter((row) => {
      const metadata = row.metadata as { feedbackId?: unknown } | null;
      return (
        metadata !== null && typeof metadata === 'object' && metadata.feedbackId === feedbackId
      );
    })
    .map((row) => {
      const metadata = row.metadata as {
        previous?: unknown;
        new?: unknown;
      } | null;
      return {
        action: row.action,
        at: row.createdAt,
        admin: row.user,
        previous: typeof metadata?.previous === 'string' ? metadata.previous : null,
        next: typeof metadata?.new === 'string' ? metadata.new : null,
      };
    });
}

/** Triagem administrativa: status e/ou prioridade + AuditLog. Transições
 * reversíveis (qualquer status → qualquer status) — a decisão fica com o
 * admin e o histórico registra tudo. */
export async function adminUpdateFeedback(input: {
  feedbackId: string;
  status?: FeedbackStatus | undefined;
  priority?: FeedbackPriority | undefined;
  adminUserId: string;
}): Promise<'ok' | 'not_found'> {
  const existing = await prisma.feedback.findUnique({
    where: { id: input.feedbackId },
    select: { id: true, status: true, priority: true },
  });
  if (!existing) return 'not_found';

  const statusChanged = input.status !== undefined && input.status !== existing.status;
  const priorityChanged = input.priority !== undefined && input.priority !== existing.priority;

  await prisma.$transaction(async (tx) => {
    await tx.feedback.update({
      where: { id: existing.id },
      data: {
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(statusChanged
          ? { lastStatusChangedAt: new Date(), lastStatusChangedById: input.adminUserId }
          : {}),
      },
    });
    if (statusChanged) {
      await tx.auditLog.create({
        data: {
          action: FEEDBACK_STATUS_CHANGE_ACTION,
          userId: input.adminUserId,
          metadata: {
            feedbackId: existing.id,
            previous: existing.status,
            new: input.status,
          },
        },
      });
    }
    if (priorityChanged) {
      await tx.auditLog.create({
        data: {
          action: FEEDBACK_PRIORITY_CHANGE_ACTION,
          userId: input.adminUserId,
          metadata: {
            feedbackId: existing.id,
            previous: existing.priority,
            new: input.priority,
          },
        },
      });
    }
  });

  return 'ok';
}
