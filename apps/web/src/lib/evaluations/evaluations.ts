// ─── Avaliações no painel (espec. de evolução §5) ──────────────────
// Estatísticas reais (total, média, % positivas 4–5, distribuição 1–5,
// convites sem resposta, evolução por dia) + listagem com filtros.
// Server-safe (não worker-safe: só o painel usa). TODA query filtra por
// tenantId — o client nunca informa escopo (isolamento estrutural).
// Convites PENDING são "sem resposta", NUNCA viram nota inventada.

import { prisma } from '@smartatende/database';

import type { EvaluationChannelKey, EvaluationTypeKey } from '@/lib/evaluations/eval-core';

export type EvaluationFilters = {
  /** Período em datas civis 'YYYY-MM-DD' (inclusive). */
  from?: string;
  to?: string;
  channel?: EvaluationChannelKey;
  type?: EvaluationTypeKey;
  rating?: 1 | 2 | 3 | 4 | 5;
  professionalId?: string;
  serviceId?: string;
  /** Busca no comentário e no nome do cliente. */
  search?: string;
};

/** 30 dias de janela padrão da evolução. */
const DEFAULT_EVOLUTION_DAYS = 30;

type RatingKey = 1 | 2 | 3 | 4 | 5;

export type EvaluationStats = {
  total: number;
  average: number | null;
  positiveCount: number;
  positivePercent: number | null;
  distribution: Record<RatingKey, number>;
  unansweredInvites: number;
  evolution: { date: string; total: number; average: number }[];
};

function buildWhere(tenantId: string, filters: EvaluationFilters) {
  return {
    tenantId,
    ...(filters.from || filters.to
      ? {
          createdAt: {
            ...(filters.from ? { gte: startOfDay(filters.from) } : {}),
            ...(filters.to ? { lte: endOfDay(filters.to) } : {}),
          },
        }
      : {}),
    ...(filters.channel ? { channel: filters.channel } : {}),
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.rating ? { rating: filters.rating } : {}),
    ...(filters.professionalId ? { professionalId: filters.professionalId } : {}),
    ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
    ...(filters.search
      ? {
          OR: [
            { comment: { contains: filters.search, mode: 'insensitive' as const } },
            { contact: { name: { contains: filters.search, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };
}

function startOfDay(date: string): Date {
  return new Date(`${date}T00:00:00.000-03:00`);
}

function endOfDay(date: string): Date {
  return new Date(`${date}T23:59:59.999-03:00`);
}

/** Datas civis do período da evolução (default: últimos 30 dias, Brasil). */
function evolutionDates(from?: string, to?: string): string[] {
  const end = to ? new Date(`${to}T12:00:00-03:00`) : new Date();
  const start = from
    ? new Date(`${from}T12:00:00-03:00`)
    : new Date(end.getTime() - (DEFAULT_EVOLUTION_DAYS - 1) * 24 * 60 * 60 * 1000);
  const days = Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1;
  const dates: string[] = [];
  const cursor = new Date(start.getTime());
  for (let i = 0; i < Math.min(Math.max(days, 1), 366); i += 1) {
    dates.push(civilDate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

/** 'YYYY-MM-DD' da data (sem shift de fuso: componentes locais do input). */
function civilDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Agrupa por data civil de São Paulo: createdAt (UTC) + offset -3h. */
function civilDateFromUtc(createdAt: Date): string {
  return civilDate(new Date(createdAt.getTime() - 3 * 60 * 60 * 1000));
}

/**
 * Estatísticas das avaliações (todas as consultas escopadas pelo tenant).
 * A evolução usa o mesmo período dos filtros (default 30 dias); a média é
 * arredondada a 1 casa para o painel.
 */
export async function getEvaluationStats(
  tenantId: string,
  filters: EvaluationFilters = {},
): Promise<EvaluationStats> {
  const where = buildWhere(tenantId, filters);
  const dates = evolutionDates(filters.from, filters.to);
  // evolutionDates sempre devolve ≥ 1 dia (clampado em [1, 366]).
  const fromDate = dates[0] ?? new Date().toISOString().slice(0, 10);
  const toDate = dates[dates.length - 1] ?? fromDate;

  const [grouped, unanswered, evolutionRows] = await Promise.all([
    prisma.evaluation.groupBy({
      by: ['rating'],
      where,
      _count: { _all: true },
      _avg: { rating: true },
    }),
    prisma.evaluationInvite.count({
      where: { tenantId, status: 'PENDING' },
    }),
    prisma.evaluation.findMany({
      where: {
        tenantId,
        createdAt: { gte: startOfDay(fromDate), lte: endOfDay(toDate) },
        ...(filters.channel ? { channel: filters.channel } : {}),
        ...(filters.type ? { type: filters.type } : {}),
        ...(filters.professionalId ? { professionalId: filters.professionalId } : {}),
        ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
      },
      select: { createdAt: true, rating: true },
    }),
  ]);

  const distribution: Record<RatingKey, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let total = 0;
  let ratingSum = 0;
  for (const row of grouped) {
    const key = row.rating as RatingKey;
    const count = row._count._all;
    distribution[key] = count;
    total += count;
    ratingSum += key * count;
  }
  const average = total > 0 ? Math.round((ratingSum / total) * 10) / 10 : null;
  const positiveCount = distribution[4] + distribution[5];
  const positivePercent = total > 0 ? Math.round((positiveCount / total) * 1000) / 10 : null;

  // Evolução: avaliações por dia civil + média do dia.
  const perDay = new Map<string, { total: number; sum: number }>();
  for (const row of evolutionRows) {
    const date = civilDateFromUtc(row.createdAt);
    const bucket = perDay.get(date) ?? { total: 0, sum: 0 };
    bucket.total += 1;
    bucket.sum += row.rating;
    perDay.set(date, bucket);
  }
  const evolution = dates.map((date) => {
    const bucket = perDay.get(date);
    if (!bucket) return { date, total: 0, average: 0 };
    return {
      date,
      total: bucket.total,
      average: Math.round((bucket.sum / bucket.total) * 10) / 10,
    };
  });

  return {
    total,
    average,
    positiveCount,
    positivePercent,
    distribution,
    unansweredInvites: unanswered,
    evolution,
  };
}

export type EvaluationListItem = {
  id: string;
  rating: number;
  comment: string | null;
  type: EvaluationTypeKey;
  channel: string;
  createdAt: Date;
  contactName: string | null;
  professionalName: string | null;
  serviceName: string | null;
  conversationId: string | null;
  appointmentId: string | null;
};

const PAGE_SIZE = 50;

/** Listagem paginada para a tabela do painel (filtros iguais às stats). */
export async function listEvaluations(
  tenantId: string,
  filters: EvaluationFilters = {},
  page = 1,
): Promise<{ items: EvaluationListItem[]; total: number }> {
  const where = buildWhere(tenantId, filters);
  const [rows, total] = await Promise.all([
    prisma.evaluation.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: PAGE_SIZE,
      skip: Math.max(page - 1, 0) * PAGE_SIZE,
      select: {
        id: true,
        rating: true,
        comment: true,
        type: true,
        channel: true,
        createdAt: true,
        conversationId: true,
        appointmentId: true,
        contact: { select: { name: true } },
        professional: { select: { name: true } },
        service: { select: { name: true } },
      },
    }),
    prisma.evaluation.count({ where }),
  ]);

  return {
    items: rows.map((row) => ({
      id: row.id,
      rating: row.rating,
      comment: row.comment,
      type: row.type,
      channel: row.channel,
      createdAt: row.createdAt,
      contactName: row.contact?.name ?? null,
      professionalName: row.professional?.name ?? null,
      serviceName: row.service?.name ?? null,
      conversationId: row.conversationId,
      appointmentId: row.appointmentId,
    })),
    total,
  };
}

/** Comentários REAIS recentes para o resumo da IA (nunca notas inventadas
 * nem comentários vazios) — a action limita e faz o disclaimer de amostra. */
export async function listRecentEvaluationComments(
  tenantId: string,
  limit = 100,
): Promise<{ id: string; rating: number; comment: string; createdAt: Date }[]> {
  const rows = await prisma.evaluation.findMany({
    where: { tenantId, comment: { not: null } },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: { id: true, rating: true, comment: true, createdAt: true },
  });
  return rows
    .filter((row): row is { id: string; rating: number; comment: string; createdAt: Date } =>
      Boolean(row.comment),
    )
    .map((row) => ({
      id: row.id,
      rating: row.rating,
      comment: row.comment.trim(),
      createdAt: row.createdAt,
    }))
    .filter((row) => row.comment.length > 0);
}

/** Opções dos filtros (profissionais/serviços avaliados no tenant). */
export async function listEvaluationFilterOptions(tenantId: string): Promise<{
  professionals: { id: string; name: string }[];
  services: { id: string; name: string }[];
}> {
  const [professionals, services] = await Promise.all([
    prisma.professional.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    prisma.service.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    }),
  ]);
  return { professionals, services };
}
