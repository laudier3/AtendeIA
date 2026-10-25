// ─── Consultas da agenda profissional (painel) ──────────────────────
// Worker-safe (sem server-only): listagem/detalhe/overview/calendário
// do módulo profissional. TUDO escopado por tenantId da sessão — os ids
// de profissional/serviço dos filtros também são validados pelo escopo
// (anti-IDOR: filtro de outro tenant simplesmente não bate na query).
// Cancelamento é SUAVE: linhas CANCELLED existem para o histórico e o
// painel lista/filtra por elas; os cálculos de DISPONIBILIDADE (em
// scheduling-core) as ignoram.

import { prisma } from '@smartatende/database';

import {
  APPOINTMENT_STATUS_KEYS,
  addDaysToDate,
  getAvailabilityWindows,
  getBrazilDateParts,
  weekdayOfDate,
  type AppointmentStatusKey,
} from './scheduling-core';
import { getPreChartView, type PreChartView } from './prechart-core';
import type { PreChartStatusKey } from './prechart-shared';

export type AppointmentListRow = {
  id: string;
  date: string;
  startMinutes: number;
  durationMinutes: number;
  status: AppointmentStatusKey;
  origin: string;
  contactName: string | null;
  /** Nome do cliente em texto livre quando não há contato vinculado. */
  clientName: string | null;
  contactPhone: string | null;
  clientPhone: string | null;
  serviceName: string | null;
  professionalName: string | null;
  /** Foto do profissional vinculado (link ou upload) — fallback = iniciais. */
  professionalAvatarUrl: string | null;
  internalNotes: string | null;
  /** Indicador do pré-prontuário (spec out/2026): NONE = sem pré-prontuário
   * (manual/sem confirmação), status real quando existe, ERROR quando a
   * criação automática falhou (notificação PRECHART_ERROR). */
  preChartStatus: 'NONE' | PreChartStatusKey | 'ERROR';
  createdAt: Date;
};

export type AppointmentListFilters = {
  /** Busca por nome do contato/cliente, telefone, serviço ou profissional. */
  search?: string;
  professionalId?: string;
  serviceId?: string;
  status?: AppointmentStatusKey;
  dateFrom?: string;
  dateTo?: string;
};

export type AppointmentListResult = {
  rows: AppointmentListRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

const LIST_SELECT = {
  id: true,
  date: true,
  startMinutes: true,
  durationMinutes: true,
  status: true,
  origin: true,
  notes: true,
  clientPhone: true,
  internalNotes: true,
  createdAt: true,
  contact: { select: { name: true, phone: true } },
  service: { select: { name: true } },
  professional: { select: { name: true, avatarUrl: true } },
  preChart: { select: { status: true } },
  notifications: { where: { kind: 'PRECHART_ERROR' }, select: { id: true }, take: 1 },
} as const;

function toListRow(row: PrismaLikeAppointmentRow): AppointmentListRow {
  return {
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    durationMinutes: row.durationMinutes,
    status: row.status,
    origin: row.origin,
    contactName: row.contact?.name ?? null,
    clientName: row.contact ? null : row.notes,
    contactPhone: row.contact?.phone ?? null,
    clientPhone: row.contact ? null : row.clientPhone,
    serviceName: row.service?.name ?? null,
    professionalName: row.professional?.name ?? null,
    professionalAvatarUrl: row.professional?.avatarUrl ?? null,
    internalNotes: row.internalNotes,
    preChartStatus: row.preChart
      ? row.preChart.status
      : row.notifications.length > 0
        ? 'ERROR'
        : 'NONE',
    createdAt: row.createdAt,
  };
}

type PrismaLikeAppointmentRow = {
  id: string;
  date: string;
  startMinutes: number;
  durationMinutes: number;
  status: AppointmentStatusKey;
  origin: string;
  notes: string | null;
  clientPhone: string | null;
  internalNotes: string | null;
  createdAt: Date;
  contact: { name: string | null; phone: string | null } | null;
  service: { name: string } | null;
  professional: { name: string; avatarUrl: string | null } | null;
  preChart: { status: PreChartStatusKey } | null;
  notifications: { id: string }[];
};

/**
 * Agendamentos do tenant com busca/filtros/paginação. Todos os status
 * (inclusive CANCELLED — o cancelamento é suave e o painel mostra o
 * histórico); `status` filtra. Ordenação: data crescente (próximos
 * primeiro) ou decrescente via `sort`.
 */
export async function listAppointments(
  tenantId: string,
  filters: AppointmentListFilters = {},
  opts: { page?: number; pageSize?: number; sort?: 'dateAsc' | 'dateDesc' } = {},
): Promise<AppointmentListResult> {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, opts.pageSize ?? 20));
  const search = filters.search?.trim();
  const dateRange =
    filters.dateFrom || filters.dateTo
      ? {
          date: {
            ...(filters.dateFrom ? { gte: filters.dateFrom } : {}),
            ...(filters.dateTo ? { lte: filters.dateTo } : {}),
          },
        }
      : {};

  const where = {
    tenantId,
    ...(filters.status ? { status: filters.status } : {}),
    // Filtros por id SEM escopo do tenant no where do filtro? NÃO — o id
    // do filtro entra no where como está, mas a linha só retorna se o
    // registro estiver linkado ao MESMO tenant (join por FK). Id de outro
    // tenant não casa com nenhuma linha deste tenant: anti-IDOR por
    // construção (nada de dados vaza, nada de outro tenant aparece).
    ...(filters.professionalId ? { professionalId: filters.professionalId } : {}),
    ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
    ...dateRange,
    ...(search
      ? {
          OR: [
            { contact: { name: { contains: search, mode: 'insensitive' as const } } },
            { contact: { phone: { contains: search, mode: 'insensitive' as const } } },
            { notes: { contains: search, mode: 'insensitive' as const } },
            { clientPhone: { contains: search, mode: 'insensitive' as const } },
            { service: { name: { contains: search, mode: 'insensitive' as const } } },
            { professional: { name: { contains: search, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.appointment.findMany({
      where,
      orderBy: [
        { date: opts.sort === 'dateDesc' ? 'desc' : 'asc' },
        { startMinutes: opts.sort === 'dateDesc' ? 'desc' : 'asc' },
      ],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: LIST_SELECT,
    }),
    prisma.appointment.count({ where }),
  ]);
  return {
    rows: rows.map(toListRow),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export type AppointmentHistoryView = {
  id: string;
  kind: string;
  fromValue: string | null;
  toValue: string | null;
  note: string | null;
  actorSource: string | null;
  actorUserName: string | null;
  createdAt: Date;
};

export type AppointmentDetailView = {
  id: string;
  date: string;
  startMinutes: number;
  durationMinutes: number;
  status: AppointmentStatusKey;
  origin: string;
  contact: { id: string; name: string; phone: string | null } | null;
  clientName: string | null;
  clientPhone: string | null;
  service: { id: string; name: string } | null;
  professional: { id: string; name: string; avatarUrl: string | null } | null;
  conversationId: string | null;
  internalNotes: string | null;
  createdAt: Date;
  canceledAt: Date | null;
  createdBy: { id: string; name: string } | null;
  canceledBy: { id: string; name: string } | null;
  /** Histórico de mudanças (mais recente primeiro) — registra QUEM
   * mudou O QUÊ e quando (origem IA/painel). */
  history: AppointmentHistoryView[];
  /** Pré-prontuário vinculado (spec out/2026) — null quando não existe
   * (manual ou ainda sem confirmação). */
  preChart: PreChartView | null;
};

/** Detalhe do agendamento com histórico de mudanças (escopo tenant). */
export async function getAppointmentDetail(
  tenantId: string,
  appointmentId: string,
): Promise<AppointmentDetailView | null> {
  const row = await prisma.appointment.findFirst({
    where: { id: appointmentId, tenantId },
    select: {
      ...LIST_SELECT,
      contact: { select: { id: true, name: true, phone: true } },
      service: { select: { id: true, name: true } },
      professional: { select: { id: true, name: true, avatarUrl: true } },
      conversationId: true,
      canceledAt: true,
      createdBy: { select: { id: true, name: true } },
      canceledBy: { select: { id: true, name: true } },
      history: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          kind: true,
          fromValue: true,
          toValue: true,
          note: true,
          actorSource: true,
          actorUser: { select: { name: true } },
          createdAt: true,
        },
      },
    },
  });
  if (!row) return null;
  // Pré-prontuário (mesmo escopo tenant — a view revalida o vínculo).
  const preChart = await getPreChartView(tenantId, appointmentId);
  return {
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    durationMinutes: row.durationMinutes,
    status: row.status,
    origin: row.origin,
    contact: row.contact
      ? { id: row.contact.id, name: row.contact.name, phone: row.contact.phone }
      : null,
    clientName: row.contact ? null : row.notes,
    clientPhone: row.contact ? null : row.clientPhone,
    service: row.service ? { id: row.service.id, name: row.service.name } : null,
    professional: row.professional
      ? {
          id: row.professional.id,
          name: row.professional.name,
          avatarUrl: row.professional.avatarUrl,
        }
      : null,
    conversationId: row.conversationId,
    internalNotes: row.internalNotes,
    createdAt: row.createdAt,
    canceledAt: row.canceledAt,
    createdBy: row.createdBy,
    canceledBy: row.canceledBy,
    history: row.history.map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      fromValue: entry.fromValue,
      toValue: entry.toValue,
      note: entry.note,
      actorSource: entry.actorSource,
      actorUserName: entry.actorUser?.name ?? null,
      createdAt: entry.createdAt,
    })),
    preChart,
  };
}

export type AgendaOverviewFilters = {
  professionalId?: string;
  serviceId?: string;
  status?: AppointmentStatusKey;
  /** Período em 'YYYY-MM-DD' (padrão: só hoje). Ambos ou nenhum. */
  dateFrom?: string;
  dateTo?: string;
};

export type AgendaOverview = {
  /** Hoje no fuso da empresa (America/Sao_Paulo). */
  today: string;
  /** Período efetivo dos indicadores (padrão: hoje..hoje). */
  period: { from: string; to: string };
  /** Agendamentos não cancelados no período. */
  totalPeriod: number;
  /** Aguardando confirmação (status PENDING, do início do período em diante). */
  pendingConfirmations: number;
  /** Cancelados no período (por data de cancelamento). */
  cancellationsInPeriod: number;
  /** Agendamentos não cancelados nos 7 dias a partir do início do período. */
  upcomingWeek: number;
  /** Taxa de ocupação média do período (% dos minutos da grade ocupados;
   * null quando nenhum dia do período tem grade). */
  occupancyRate: number | null;
  /** Contagem por status no período. */
  statusCounts: Record<AppointmentStatusKey, number>;
  /** Próximos agendamentos (do início do período em diante, não cancelados, máx. 10). */
  nextAppointments: AppointmentListRow[];
  /** Ocupação por dia dos 7 dias a partir do início do período (mini-gráfico). */
  next7Days: { date: string; weekday: string; count: number }[];
};

/**
 * Indicadores REAIS da visão geral (nada de dados fake): agendamentos no
 * período, pendências, cancelamentos, ocupação e próximos atendimentos —
 * todos direto do banco, escopados por tenant. Os filtros são opcionais e
 * SEMPRE escopados pelo tenant na query (anti-IDOR).
 */
export async function getAgendaOverview(
  tenantId: string,
  filters: AgendaOverviewFilters = {},
): Promise<AgendaOverview> {
  const today = getBrazilDateParts().date;
  const from = filters.dateFrom ?? today;
  const to = filters.dateTo ?? today;
  const weekEnd = addDaysToDate(from, 6);
  const scope = {
    ...(filters.professionalId ? { professionalId: filters.professionalId } : {}),
    ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
    ...(filters.status ? { status: filters.status } : {}),
  };

  const [statusRows, pending, canceled, upcoming, weekRows, nextRows, windows, totalPeriod] =
    await Promise.all([
      prisma.appointment.groupBy({
        by: ['status'],
        where: { tenantId, date: { gte: from, lte: to }, ...scope },
        _count: { _all: true },
      }),
      prisma.appointment.count({
        where: {
          tenantId,
          date: { gte: from },
          status: 'PENDING',
          ...(filters.professionalId ? { professionalId: filters.professionalId } : {}),
          ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
        },
      }),
      prisma.appointment.count({
        where: {
          tenantId,
          status: 'CANCELLED',
          canceledAt: {
            gte: new Date(`${from}T00:00:00-03:00`),
            lte: new Date(`${to}T23:59:59-03:00`),
          },
          ...(filters.professionalId ? { professionalId: filters.professionalId } : {}),
          ...(filters.serviceId ? { serviceId: filters.serviceId } : {}),
        },
      }),
      prisma.appointment.count({
        where: {
          tenantId,
          date: { gte: from, lte: weekEnd },
          status: { not: 'CANCELLED' },
          ...scope,
        },
      }),
      prisma.appointment.groupBy({
        by: ['date'],
        where: {
          tenantId,
          date: { gte: from, lte: weekEnd },
          status: { not: 'CANCELLED' },
          ...scope,
        },
        _count: { _all: true },
      }),
      prisma.appointment.findMany({
        where: { tenantId, date: { gte: from }, status: { not: 'CANCELLED' }, ...scope },
        orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
        take: 10,
        select: LIST_SELECT,
      }),
      getAvailabilityWindows(tenantId),
      prisma.appointment.count({
        where: { tenantId, date: { gte: from, lte: to }, status: { not: 'CANCELLED' }, ...scope },
      }),
    ]);

  const statusCounts = Object.fromEntries(
    APPOINTMENT_STATUS_KEYS.map((status) => [status, 0]),
  ) as Record<AppointmentStatusKey, number>;
  for (const row of statusRows) statusCounts[row.status] = row._count._all;

  // Ocupação do período: para cada dia com grade, minutos ocupados ÷
  // minutos da grade do dia; a taxa é a média ponderada pelos dias com
  // grade (dias sem grade não entram no denominador). Período limitado a
  // 62 dias — o painel valida e a lib protege o cálculo.
  const dayCount = Math.min(62, Math.max(1, diffDays(from, to) + 1));
  const dayList = Array.from({ length: dayCount }, (_, index) => addDaysToDate(from, index));
  let occupancyRate: number | null = null;
  const occupiedByDate = await prisma.appointment.groupBy({
    by: ['date'],
    where: { tenantId, date: { gte: from, lte: to }, status: { not: 'CANCELLED' }, ...scope },
    _sum: { durationMinutes: true },
  });
  const occupiedMap = new Map(
    occupiedByDate.map((row) => [row.date, row._sum.durationMinutes ?? 0]),
  );
  let windowMinutes = 0;
  let occupiedMinutes = 0;
  for (const date of dayList) {
    const dayWindows = windows.filter((window) => window.dayOfWeek === weekdayOfDate(date));
    const dayWindowMinutes = dayWindows.reduce(
      (sum, window) => sum + Math.max(0, window.endMinutes - window.startMinutes),
      0,
    );
    if (dayWindowMinutes === 0) continue;
    windowMinutes += dayWindowMinutes;
    occupiedMinutes += Math.min(dayWindowMinutes, occupiedMap.get(date) ?? 0);
  }
  if (windowMinutes > 0) {
    occupancyRate = Math.min(100, Math.round((occupiedMinutes / windowMinutes) * 100));
  }

  const countsByDate = new Map(weekRows.map((row) => [row.date, row._count._all]));
  const next7Days = Array.from({ length: 7 }, (_, index) => {
    const date = addDaysToDate(from, index);
    return {
      date,
      weekday: ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][weekdayOfDate(date)] ?? 'dom',
      count: countsByDate.get(date) ?? 0,
    };
  });

  return {
    today,
    period: { from, to },
    totalPeriod,
    pendingConfirmations: pending,
    cancellationsInPeriod: canceled,
    upcomingWeek: upcoming,
    occupancyRate,
    statusCounts,
    nextAppointments: nextRows.map(toListRow),
    next7Days,
  };
}

/** Dias de diferença entre duas datas civis 'YYYY-MM-DD' (a - b). */
function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round(
    (Date.UTC(ay!, (am ?? 1) - 1, ad) - Date.UTC(by!, (bm ?? 1) - 1, bd)) / 86_400_000,
  );
}

export type CalendarAppointmentView = {
  id: string;
  date: string;
  startMinutes: number;
  durationMinutes: number;
  status: AppointmentStatusKey;
  origin: string;
  professionalId: string | null;
  clientLabel: string;
  serviceName: string | null;
  professionalName: string | null;
  professionalAvatarUrl: string | null;
};

/**
 * Agendamentos para o calendário do painel (dia/semana/mês) — inclui
 * CANCELLADOS (o calendário mostra o status real do dia, com cor própria
 * e legenda). `from`/`to` em 'YYYY-MM-DD' inclusive.
 */
export async function getCalendarAppointments(
  tenantId: string,
  from: string,
  to: string,
  professionalId?: string,
): Promise<CalendarAppointmentView[]> {
  const rows = await prisma.appointment.findMany({
    where: {
      tenantId,
      date: { gte: from, lte: to },
      ...(professionalId ? { professionalId } : {}),
    },
    orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
    select: {
      id: true,
      date: true,
      startMinutes: true,
      durationMinutes: true,
      status: true,
      origin: true,
      professionalId: true,
      notes: true,
      contact: { select: { name: true } },
      service: { select: { name: true } },
      professional: { select: { name: true, avatarUrl: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    durationMinutes: row.durationMinutes,
    status: row.status,
    origin: row.origin,
    professionalId: row.professionalId,
    clientLabel: row.contact?.name ?? row.notes ?? 'Cliente',
    serviceName: row.service?.name ?? null,
    professionalName: row.professional?.name ?? null,
    professionalAvatarUrl: row.professional?.avatarUrl ?? null,
  }));
}
