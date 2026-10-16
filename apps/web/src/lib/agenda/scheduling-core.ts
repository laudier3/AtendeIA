// ─── Agenda de horários (grade semanal + agendamentos) ────────────
// Worker-safe (sem next/server-only): consumido pelas tools da IA (web E
// worker) e pelas server actions do painel. TODO cálculo de data usa o
// fuso de BRASÍLIA (America/Sao_Paulo) — o container roda em UTC e "hoje"
// para o cliente é a data de Brasília (23h BRT já é o dia seguinte em
// UTC). A grade é semanal recorrente (dias da semana × janelas de
// horário) com slots de 30 min; agendamento confirmado na hora, sem
// aprovação humana. Cancelar = DELETE (audit log guarda o histórico e o
// slot libera). Feature 5: profissionais com grade/bloqueios próprios —
// o unique (tenantId, date, startMinutes, professionalId) + o índice
// parcial do caso geral protegem contra double-booking em corrida.

import { prisma, Prisma } from '@smartatende/database';

import { publishConversationEvent } from '@/lib/whatsapp/realtime';

export const BRAZIL_TIME_ZONE = 'America/Sao_Paulo';
export const SLOT_MINUTES = 30;

/** P2002 = violação de unicidade. Cópia local do isUniqueViolation de
 * connection.ts — aquela lib é server-only e este arquivo é worker-safe. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

export const WEEKDAY_LABELS_PT: readonly string[] = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
];

const WEEKDAY_FROM_ABBREV: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Intl do fuso de Brasília — ICU completo no node:24-alpine do worker. */
const brazilPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BRAZIL_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export type BrazilDateParts = {
  /** 'YYYY-MM-DD' do fuso de Brasília. */
  date: string;
  /** 0=domingo … 6=sábado (Brasília). */
  dayOfWeek: number;
  /** Minutos desde a meia-noite (Brasília). */
  minutes: number;
};

/** "Hoje" no fuso de Brasília — NUNCA usar new Date().getDay()/toISOString
 * direto: o container roda em UTC e 23h BRT já é o dia seguinte. */
export function getBrazilDateParts(now: Date = new Date()): BrazilDateParts {
  const parts = brazilPartsFormatter.formatToParts(now);
  const value = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const hour = Number(value('hour'));
  const minute = Number(value('minute'));
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    dayOfWeek: WEEKDAY_FROM_ABBREV[value('weekday')] ?? 0,
    minutes: hour * 60 + (Number.isNaN(minute) ? 0 : minute),
  };
}

/** Dia da semana de uma data civil 'YYYY-MM-DD' (aritmética pura — o dia
 * da semana de uma data civil independe de fuso). */
export function weekdayOfDate(dateStr: string): number {
  const [year = 0, month = 1, day = 1] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Soma `days` dias civis a uma data 'YYYY-MM-DD' (sem fuso). */
export function addDaysToDate(dateStr: string, days: number): string {
  const [year = 0, month = 1, day = 1] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** 'HH:MM' → minutos desde a meia-noite. */
export function timeLabelToMinutes(label: string): number {
  const [hour = 0, minute = 0] = label.split(':').map(Number);
  return hour * 60 + minute;
}

// ─── Bloqueios de profissional (Feature 5) — helpers puros ─────────

/**
 * Valida a faixa de um bloqueio: ou dia inteiro (ambos nulos) ou faixa
 * alinhada aos 30 min dentro do dia (início < fim). Devolve a mensagem
 * de erro em pt-BR ou null quando válida.
 */
export function validateBlockRange(input: {
  startMinutes?: number | null;
  endMinutes?: number | null;
}): string | null {
  const { startMinutes, endMinutes } = input;
  const fullDay = startMinutes === null && endMinutes === null;
  const partial = typeof startMinutes === 'number' && typeof endMinutes === 'number';
  if (!fullDay && !partial) {
    return 'Informe os dois horários da pausa ou deixe ambos vazios para o dia inteiro.';
  }
  if (partial) {
    if (startMinutes < 0 || endMinutes > 1440 || startMinutes >= endMinutes) {
      return 'Horários inválidos: início antes do fim, dentro do dia (00:00–24:00).';
    }
    if (startMinutes % SLOT_MINUTES !== 0 || endMinutes % SLOT_MINUTES !== 0) {
      return 'Os horários da pausa precisam ser alinhados aos 30 minutos.';
    }
  }
  return null;
}

export type BlockRangeLike = {
  date: string;
  startMinutes: number | null;
  endMinutes: number | null;
};

/** Um slot de 30 min (date+startMinutes) cai dentro de algum bloqueio? */
export function isSlotBlocked(
  blocks: readonly BlockRangeLike[],
  date: string,
  startMinutes: number,
): boolean {
  return blocks.some((block) => {
    if (block.date !== date) return false;
    if (block.startMinutes === null || block.endMinutes === null) return true; // dia inteiro
    return startMinutes >= block.startMinutes && startMinutes + SLOT_MINUTES <= block.endMinutes;
  });
}

/** Minutos de slot (alinhados aos 30) cobertos por bloqueios do
 * profissional na data — usado para riscar horários livres. */
async function getBlockedSlotMinutes(
  tenantId: string,
  professionalId: string,
  dateStr: string,
): Promise<Set<number>> {
  const blocks = await prisma.professionalBlock.findMany({
    where: { tenantId, professionalId, date: dateStr },
    select: { startMinutes: true, endMinutes: true },
  });
  const set = new Set<number>();
  for (const block of blocks) {
    const from = block.startMinutes ?? 0;
    const until = block.endMinutes ?? 1440;
    for (let minutes = from; minutes < until; minutes += SLOT_MINUTES) set.add(minutes);
  }
  return set;
}

/** Minutos desde a meia-noite → 'HH:MM'. */
export function minutesToTimeLabel(minutes: number): string {
  const hour = Math.floor(minutes / 60)
    .toString()
    .padStart(2, '0');
  const minute = (minutes % 60).toString().padStart(2, '0');
  return `${hour}:${minute}`;
}

/** 'YYYY-MM-DD' → 'dd/mm/aaaa' para exibição. */
export function formatBrazilDate(dateStr: string): string {
  const [year, month, day] = dateStr.split('-');
  return `${day}/${month}/${year}`;
}

export type AvailabilityWindowLike = {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
};

/**
 * Slots livres derivados das janelas do dia — função PURA (unit-testável
 * com `now` injetado). Janelas sobrepostas deduplicam (Set). Data passada
 * → vazio; data de HOJE (Brasília) filtra os horários que já passaram.
 */
export function generateSlotsForDay(
  windows: readonly AvailabilityWindowLike[],
  dateStr: string,
  now?: Date,
): string[] {
  const today = getBrazilDateParts(now);
  if (dateStr < today.date) return [];
  const weekday = weekdayOfDate(dateStr);
  const slots = new Set<number>();
  for (const window of windows) {
    if (window.dayOfWeek !== weekday) continue;
    for (
      let start = window.startMinutes;
      start + SLOT_MINUTES <= window.endMinutes;
      start += SLOT_MINUTES
    ) {
      slots.add(start);
    }
  }
  return [...slots]
    .sort((a, b) => a - b)
    .filter((start) => dateStr !== today.date || start > today.minutes)
    .map(minutesToTimeLabel);
}

/** Janelas de disponibilidade (ordenadas por dia/hora). Sem
 * `professionalId` → grade GERAL do tenant (janelas com professionalId
 * NULL); com → grade do profissional, com FALLBACK para a grade geral
 * quando o profissional não tem grade própria. */
export async function getAvailabilityWindows(
  tenantId: string,
  professionalId?: string,
): Promise<AvailabilityWindowLike[]> {
  const rows = await prisma.availabilityWindow.findMany({
    where: { tenantId, professionalId: professionalId ?? null },
    orderBy: [{ dayOfWeek: 'asc' }, { startMinutes: 'asc' }],
    select: { dayOfWeek: true, startMinutes: true, endMinutes: true },
  });
  if (professionalId && rows.length === 0) {
    return prisma.availabilityWindow.findMany({
      where: { tenantId, professionalId: null },
      orderBy: [{ dayOfWeek: 'asc' }, { startMinutes: 'asc' }],
      select: { dayOfWeek: true, startMinutes: true, endMinutes: true },
    });
  }
  return rows;
}

/** Substitui a grade inteira do tenant (deleteMany + createMany — mesmo
 * padrão do replace de serviços em company-info-core). */
export async function saveAvailabilityWindows(
  tenantId: string,
  windows: readonly AvailabilityWindowLike[],
): Promise<void> {
  await prisma.$transaction([
    prisma.availabilityWindow.deleteMany({ where: { tenantId, professionalId: null } }),
    prisma.availabilityWindow.createMany({
      data: windows.map((window) => ({
        tenantId,
        dayOfWeek: window.dayOfWeek,
        startMinutes: window.startMinutes,
        endMinutes: window.endMinutes,
      })),
    }),
  ]);
}

/** Substitui a grade de UM profissional (deleteMany + createMany escopados
 * por professionalId — a grade geral do tenant não é tocada). Recusa
 * profissional de OUTRO tenant (o FK sozinho não garante escopo). */
export async function saveProfessionalWindows(
  tenantId: string,
  professionalId: string,
  windows: readonly AvailabilityWindowLike[],
): Promise<void> {
  const professional = await prisma.professional.findFirst({
    where: { id: professionalId, tenantId },
    select: { id: true },
  });
  if (!professional) throw new Error('Profissional não encontrado.');

  await prisma.$transaction([
    prisma.availabilityWindow.deleteMany({ where: { tenantId, professionalId } }),
    prisma.availabilityWindow.createMany({
      data: windows.map((window) => ({
        tenantId,
        professionalId,
        dayOfWeek: window.dayOfWeek,
        startMinutes: window.startMinutes,
        endMinutes: window.endMinutes,
      })),
    }),
  ]);
}

export type SlotQueryOptions = {
  /** Slots do PROFISSIONAL (grade própria com fallback geral + bloqueios).
   * Sem ele: slots da agenda GERAL (professionalId NULL). */
  professionalId?: string;
  now?: Date;
};

/** Horários livres de UMA data: slots das janelas menos agendamentos (e,
 * com profissional, menos bloqueios). Agendamento geral só ocupa o slot
 * geral; agendamento de profissional ocupa o slot dele E o geral (um
 * agendamento sem profissional toma o horário para qualquer um). */
export async function getAvailableSlots(
  tenantId: string,
  dateStr: string,
  opts: SlotQueryOptions = {},
): Promise<string[]> {
  const { professionalId, now } = opts;
  const windows = await getAvailabilityWindows(tenantId, professionalId);
  const free = generateSlotsForDay(windows, dateStr, now);
  const booked = await prisma.appointment.findMany({
    where: {
      tenantId,
      date: dateStr,
      ...(professionalId
        ? { OR: [{ professionalId }, { professionalId: null }] }
        : { professionalId: null }),
    },
    select: { startMinutes: true },
  });
  const bookedSet = new Set(booked.map((appointment) => appointment.startMinutes));
  const blocked = professionalId
    ? await getBlockedSlotMinutes(tenantId, professionalId, dateStr)
    : new Set<number>();
  return free.filter((label) => {
    const minutes = timeLabelToMinutes(label);
    return !bookedSet.has(minutes) && !blocked.has(minutes);
  });
}

export type AvailableDay = {
  data: string; // 'YYYY-MM-DD'
  dia_semana: string;
  horarios: string[]; // 'HH:MM', máx. 12/dia
};

/**
 * Próximos dias com horários livres (hoje + N dias), agrupados por data
 * com o dia da semana — a tool da IA devolve isto ao LLM, que NÃO precisa
 * fazer aritmética de datas (o modelo não calcula "amanhã" de forma
 * confiável). Dias sem horário livre são omitidos.
 */
export async function getNextAvailableSlots(
  tenantId: string,
  days = 3,
  opts: SlotQueryOptions = {},
): Promise<AvailableDay[]> {
  const { professionalId, now } = opts;
  const today = getBrazilDateParts(now);
  const windows = await getAvailabilityWindows(tenantId, professionalId);
  const result: AvailableDay[] = [];
  for (let offset = 0; offset < days; offset++) {
    const dateStr = addDaysToDate(today.date, offset);
    const free = generateSlotsForDay(windows, dateStr, now);
    if (free.length === 0) continue;
    const booked = await prisma.appointment.findMany({
      where: {
        tenantId,
        date: dateStr,
        ...(professionalId
          ? { OR: [{ professionalId }, { professionalId: null }] }
          : { professionalId: null }),
      },
      select: { startMinutes: true },
    });
    const bookedSet = new Set(booked.map((appointment) => appointment.startMinutes));
    const blocked = professionalId
      ? await getBlockedSlotMinutes(tenantId, professionalId, dateStr)
      : new Set<number>();
    const horarios = free
      .filter((label) => {
        const minutes = timeLabelToMinutes(label);
        return !bookedSet.has(minutes) && !blocked.has(minutes);
      })
      .slice(0, 12);
    if (horarios.length === 0) continue;
    result.push({
      data: dateStr,
      dia_semana: WEEKDAY_LABELS_PT[weekdayOfDate(dateStr)] ?? '',
      horarios,
    });
  }
  return result;
}

export type SlotWithProfessionals = {
  /** 'HH:MM' livre na data. */
  time: string;
  /** Profissionais ATIVOS disponíveis neste slot (vazio = agenda geral,
   * tenant sem profissionais). */
  professionals: { id: string; name: string }[];
};

/**
 * Horários livres da data COM quem atende em cada um — a base do vínculo
 * hora→funcionário no agendamento manual. União dos slots de cada
 * profissional ATIVO (grade própria com fallback geral + bloqueios +
 * ocupação — mesmo cálculo de getAvailableSlots, que também considera um
 * agendamento geral como ocupação para todos). `serviceId` filtra
 * profissionais com serviços vinculados que NÃO atendem o serviço (mesma
 * regra de bookAppointment). Tenant sem profissionais ativos → agenda
 * geral (professionals: [] em todos os slots).
 */
export async function getAvailableSlotsWithProfessionals(
  tenantId: string,
  dateStr: string,
  opts: { serviceId?: string; now?: Date } = {},
): Promise<SlotWithProfessionals[]> {
  const professionals = await prisma.professional.findMany({
    where: { tenantId, active: true },
    select: { id: true, name: true, services: { select: { id: true } } },
    orderBy: { name: 'asc' },
  });
  if (professionals.length === 0) {
    const general = await getAvailableSlots(tenantId, dateStr, opts);
    return general.map((time) => ({ time, professionals: [] }));
  }

  const byTime = new Map<string, { id: string; name: string }[]>();
  for (const professional of professionals) {
    if (
      opts.serviceId &&
      professional.services.length > 0 &&
      !professional.services.some((service) => service.id === opts.serviceId)
    ) {
      continue;
    }
    const slots = await getAvailableSlots(tenantId, dateStr, {
      professionalId: professional.id,
      ...(opts.now ? { now: opts.now } : {}),
    });
    for (const time of slots) {
      const list = byTime.get(time) ?? [];
      list.push({ id: professional.id, name: professional.name });
      byTime.set(time, list);
    }
  }
  return [...byTime.entries()]
    .map(([time, professionals]) => ({ time, professionals }))
    .sort((a, b) => a.time.localeCompare(b.time));
}

export type BookAppointmentInput = {
  date: string; // 'YYYY-MM-DD'
  time: string; // 'HH:MM' alinhado a 30 min
  contactId?: string;
  conversationId?: string;
  serviceId?: string;
  /** Profissional que atende (Feature 5). Tenant com profissionais ATIVOS
   * exige um; sem profissionais o agendamento segue GERAL (NULL). */
  professionalId?: string;
  /** Nome do cliente para exibição quando não há contato vinculado. */
  clientName?: string;
  /** Nome do serviço para exibição (a tool resolve antes de chamar). */
  serviceName?: string;
};

export type BookAppointmentResult =
  { ok: true; appointmentId: string; date: string; time: string } | { ok: false; error: string };

/** Erro interno: o slot foi ocupado ENTRE a checagem e o create (corrida
 * profissional × geral — o retry do nível Serializable re-checa e chega
 * aqui de novo; P2002 cobre a corrida do MESMO profissional). */
class SlotTakenError extends Error {
  constructor() {
    super('slot ocupado em corrida');
    this.name = 'SlotTakenError';
  }
}

/**
 * Marca um horário (confirmado na hora). Proteções de corrida:
 * - unique (tenantId, date, startMinutes, professionalId) → P2002 para o
 *   MESMO slot (geral × geral pelo índice parcial; profissional ×
 *   profissional idêntico pelo unique);
 * - profissional × geral: o par (NULL, X) não colide em índice — a
 *   transação Serializable + pré-checagem fecha essa corrida (o retry
 *   enxerga a linha vencedora e devolve 'ocupado').
 * Notificação no sino + auditoria são best-effort — nunca derrubam o
 * agendamento.
 */
export async function bookAppointment(
  tenantId: string,
  input: BookAppointmentInput,
  now?: Date,
): Promise<BookAppointmentResult> {
  const today = getBrazilDateParts(now);
  if (input.date < today.date) return { ok: false, error: 'essa data já passou' };
  const startMinutes = timeLabelToMinutes(input.time);
  if (input.date === today.date && startMinutes <= today.minutes) {
    return { ok: false, error: 'esse horário já passou hoje' };
  }

  const weekday = weekdayOfDate(input.date);

  // Serviço informado tem que ser DO tenant — defesa em profundidade: a
  // action do painel já verifica, mas o núcleo também serve o worker de
  // IA; nunca confiar no chamador para autorizar escopo (anti-IDOR).
  if (input.serviceId) {
    const service = await prisma.service.findFirst({
      where: { id: input.serviceId, tenantId },
      select: { id: true },
    });
    if (!service) return { ok: false, error: 'esse serviço não pertence à sua empresa' };
  }

  // Profissional: valida existência/ativo, vínculo do serviço e bloqueios.
  let professionalName: string | null = null;
  if (input.professionalId) {
    const professional = await prisma.professional.findFirst({
      where: { id: input.professionalId, tenantId, active: true },
      select: { name: true, services: { select: { id: true } } },
    });
    if (!professional) return { ok: false, error: 'profissional não encontrado ou inativo' };
    professionalName = professional.name;
    // Profissional com serviços vinculados só atende os VINCULADOS.
    if (input.serviceId && professional.services.length > 0) {
      if (!professional.services.some((service) => service.id === input.serviceId)) {
        return { ok: false, error: 'esse serviço não é atendido por este profissional' };
      }
    }
    const blocks = await prisma.professionalBlock.findMany({
      where: { tenantId, professionalId: input.professionalId, date: input.date },
      select: { date: true, startMinutes: true, endMinutes: true },
    });
    if (isSlotBlocked(blocks, input.date, startMinutes)) {
      return { ok: false, error: 'esse horário não está disponível para este profissional' };
    }
  } else {
    // Agenda GERAL: tenants com profissionais ativos agendam POR
    // profissional (a grade geral não existe mais para eles na prática).
    const hasProfessionals = await prisma.professional.count({
      where: { tenantId, active: true },
    });
    if (hasProfessionals > 0) {
      return {
        ok: false,
        error: 'esta empresa atende por profissionais — informe qual profissional vai atender',
      };
    }
  }

  const windows = await getAvailabilityWindows(tenantId, input.professionalId);
  const insideWindow = windows.some(
    (window) =>
      window.dayOfWeek === weekday &&
      startMinutes >= window.startMinutes &&
      startMinutes + SLOT_MINUTES <= window.endMinutes,
  );
  if (!insideWindow) {
    return { ok: false, error: 'horário fora do horário de atendimento da empresa' };
  }

  let appointmentId: string;
  try {
    const appointment = await prisma.$transaction(
      async (tx) => {
        const occupied = await tx.appointment.findFirst({
          where: {
            tenantId,
            date: input.date,
            startMinutes,
            ...(input.professionalId
              ? { OR: [{ professionalId: input.professionalId }, { professionalId: null }] }
              : { professionalId: null }),
          },
          select: { id: true },
        });
        if (occupied) throw new SlotTakenError();
        return tx.appointment.create({
          data: {
            tenantId,
            date: input.date,
            startMinutes,
            ...(input.contactId ? { contactId: input.contactId } : {}),
            ...(input.conversationId ? { conversationId: input.conversationId } : {}),
            ...(input.serviceId ? { serviceId: input.serviceId } : {}),
            ...(input.professionalId ? { professionalId: input.professionalId } : {}),
            // Nome do cliente em texto livre quando não há contato vinculado
            // (ex.: agendamento pelo chat da IA do painel).
            ...(input.clientName && !input.contactId ? { notes: input.clientName } : {}),
          },
          select: { id: true },
        });
      },
      // Serializable: corrida profissional × geral vira P2034 → o retry
      // re-checa e devolve 'ocupado' em vez de duplicar.
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    appointmentId = appointment.id;
  } catch (error) {
    if (error instanceof SlotTakenError) {
      return { ok: false, error: 'esse horário acabou de ser ocupado' };
    }
    if (isUniqueViolation(error)) return { ok: false, error: 'esse horário acabou de ser ocupado' };
    throw error;
  }

  try {
    const clientLabel = input.clientName?.trim() || 'Cliente';
    const serviceSuffix = input.serviceName?.trim() ? ` — ${input.serviceName.trim()}` : '';
    const professionalSuffix = professionalName ? ` com ${professionalName}` : '';
    await prisma.notification.create({
      data: {
        tenantId,
        kind: 'APPOINTMENT_BOOKED',
        title: 'Agendamento confirmado',
        body: `${clientLabel} marcou para ${WEEKDAY_LABELS_PT[weekday]}, ${formatBrazilDate(input.date)} às ${input.time}${serviceSuffix}${professionalSuffix}.`,
        link: '/painel/agenda',
        appointmentId,
      },
    });
    // Tempo real do sino: o painel aberto refaz o feed na hora
    // (publica só com a linha persistida — nunca lança sem Redis).
    await publishConversationEvent({ tenantId, type: 'notification' });
  } catch (error) {
    console.warn('[agenda] falha ao criar notificação do agendamento:', error);
  }
  try {
    await prisma.auditLog.create({
      data: {
        action: 'appointment.booked',
        tenantId,
        metadata: { appointmentId, source: input.conversationId ? 'whatsapp' : 'panel' },
      },
    });
  } catch (error) {
    console.warn('[agenda] falha ao auditar agendamento:', error);
  }
  return { ok: true, appointmentId, date: input.date, time: input.time };
}

/** Cancela um agendamento: DELETE da linha (slot libera) + DELETE da
 * notificação vinculada (o sino não pode mostrar agendamento cancelado) +
 * auditoria. Retorna false quando o agendamento não é deste tenant. */
export async function cancelAppointment(tenantId: string, appointmentId: string): Promise<boolean> {
  const deleted = await prisma.appointment.deleteMany({ where: { id: appointmentId, tenantId } });
  if (deleted.count === 0) return false;
  try {
    await prisma.notification.deleteMany({ where: { appointmentId, tenantId } });
  } catch (error) {
    console.warn('[agenda] falha ao apagar notificação do agendamento cancelado:', error);
  }
  try {
    await prisma.auditLog.create({
      data: { action: 'appointment.cancel', tenantId, metadata: { appointmentId } },
    });
  } catch (error) {
    console.warn('[agenda] falha ao auditar cancelamento:', error);
  }
  return true;
}

// ─── Agendamento de campanhas de WhatsApp (Fase 9) ─────────────────
// BRT FIXO (UTC-3, sem DST desde 2019): a conversão é aritmética pura e
// a exibição é sempre Brasília — o container roda em UTC.

/** Antecedência mínima do agendamento (o painel exige data/hora futura). */
export const MIN_SCHEDULE_AHEAD_MS = 5 * 60 * 1000;
/** Horizonte máximo do agendamento (o BullMQ nem aceita delay maior). */
export const MAX_SCHEDULE_AHEAD_MS = 30 * 24 * 60 * 60 * 1000;

/** 'YYYY-MM-DD' + 'HH:MM' (Brasília) → Date UTC (UTC = BRT + 3h). */
export function brazilDateTimeToUtc(dateStr: string, timeLabel: string): Date {
  const [year = 0, month = 1, day = 1] = dateStr.split('-').map(Number);
  const [hour = 0, minute = 0] = timeLabel.split(':').map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour + 3, minute));
}

/** Date UTC → 'dd/mm/aaaa HH:MM' em Brasília (UTC-3 fixo). */
export function formatBrazilDateTime(utc: Date): string {
  const shifted = new Date(utc.getTime() - 3 * 60 * 60 * 1000);
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const year = shifted.getUTCFullYear();
  const hour = String(shifted.getUTCHours()).padStart(2, '0');
  const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${day}/${month}/${year} ${hour}:${minute}`;
}

/** Date UTC → { date: 'YYYY-MM-DD', time: 'HH:MM' } em Brasília (UTC-3
 * fixo) — defaults de formulário de edição. */
export function brazilDatePartsFromUtc(utc: Date): { date: string; time: string } {
  const shifted = new Date(utc.getTime() - 3 * 60 * 60 * 1000);
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const year = shifted.getUTCFullYear();
  const hour = String(shifted.getUTCHours()).padStart(2, '0');
  const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
  return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}` };
}

export type UpcomingAppointmentView = {
  id: string;
  date: string;
  startMinutes: number;
  contactName: string | null;
  serviceName: string | null;
  professionalName: string | null;
  /** Nome do cliente em texto livre quando não há contato vinculado. */
  notes: string | null;
};

/** Próximos agendamentos (a partir de hoje, Brasil) para a página da
 * agenda — contato/serviço/profissional resolvidos por join. */
export async function getUpcomingAppointments(
  tenantId: string,
  limit = 50,
): Promise<UpcomingAppointmentView[]> {
  const today = getBrazilDateParts().date;
  const rows = await prisma.appointment.findMany({
    where: { tenantId, date: { gte: today } },
    orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
    take: limit,
    include: {
      contact: { select: { name: true } },
      service: { select: { name: true } },
      professional: { select: { name: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    contactName: row.contact?.name ?? null,
    serviceName: row.service?.name ?? null,
    professionalName: row.professional?.name ?? null,
    notes: row.notes,
  }));
}
