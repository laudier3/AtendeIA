// ─── Agenda de horários (grade semanal + agendamentos + configurações) ─
// Worker-safe (sem next/server-only): consumido pelas tools da IA (web E
// worker) e pelas server actions do painel. TODO cálculo de data usa o
// fuso de BRASÍLIA (America/Sao_Paulo) — o container roda em UTC e "hoje"
// para o cliente é a data de Brasília (23h BRT já é o dia seguinte em
// UTC). A grade é semanal recorrente (dias da semana × janelas de
// horário) com slots de 30 min; agendamento confirmado na hora (ou PENDING
// quando a empresa exige confirmação). Cancelar é SUAVE (status CANCELLED
// + canceledAt): o slot libera e o histórico preserva a linha.
//
// Módulo profissional (out/2026): durações variáveis (múltiplos de 30),
// intervalo entre atendimentos, antecedência mínima, horizonte máximo,
// bloqueios da EMPRESA (feriados), auto-atribuição de profissional pela
// IA, histórico de mudanças e proteção de corrida em DOIS níveis: índices
// únicos parciais (raw SQL na migração, excluindo CANCELLED) + transação
// Serializable com pré-checagem e retry de P2034.

import { randomBytes } from 'node:crypto';

import { prisma, Prisma } from '@smartatende/database';

import { requestBookingEvaluationForAppointment } from '@/lib/evaluations/eval-request';
import { ensurePreChartForConfirmedAppointment } from '@/lib/agenda/prechart-queue';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';

export const BRAZIL_TIME_ZONE = 'America/Sao_Paulo';
export const SLOT_MINUTES = 30;
/** Duração máxima de um atendimento (12h, múltiplo de 30). */
export const MAX_DURATION_MINUTES = 720;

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

/** P2034 = falha de serialização do Postgres (corrida em transação
 * Serializable) — o retry re-checa e enxerga a linha vencedora. */
function isSerializationFailure(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2034'
  );
}

/** Executa uma transação Serializable com retry de P2034 (corridas reais
 * são raras; o retry converte a falha em 'ocupado' na pré-checagem).
 * Backoff progressivo: sob carga (suíte inteira em paralelo), retries
 * IMEDIATOS re-deadlockam contra a transação vencedora — pequenos
 * intervalos dão tempo do vencedor commitar. */
async function withSerializableRetry<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  attempts = 5,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (isSerializationFailure(error) && attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
        continue;
      }
      throw error;
    }
  }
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

/** Minutos desde a meia-noite → 'HH:MM' (implementação em date-time.ts,
 * sem prisma — client importa de lá; aqui importa para uso local). */
import { formatBrazilDate, minutesToTimeLabel } from './date-time';
export { formatBrazilDate, minutesToTimeLabel };

// ─── Configurações da agenda (uma linha por tenant) ────────────────

export const DEFAULT_AGENDA_SETTINGS = {
  timezone: 'America/Sao_Paulo',
  defaultDurationMinutes: 30,
  defaultGapMinutes: 0,
  minLeadMinutes: 0,
  maxDaysAhead: 0,
  requireClientConfirmation: false,
  aiCanCancel: true,
  aiCanReschedule: true,
  aiAutoAssignProfessional: true,
  evalAfterAiService: true,
  evalAfterBooking: true,
  evalAfterService: true,
  evalAllowEdit: true,
  // Lembretes DESLIGADOS por padrão: o dono liga quando quiser (nunca
  // enviamos mensagem de lembrete sem configuração explícita).
  reminderBeforeMinutes1: null,
  reminderBeforeMinutes2: null,
} as const;

export type AgendaSettingsView = {
  timezone: string;
  defaultDurationMinutes: number;
  defaultGapMinutes: number;
  /** Antecedência mínima em minutos (0 = pode marcar para já). */
  minLeadMinutes: number;
  /** Horizonte máximo em dias (0 = ilimitado). */
  maxDaysAhead: number;
  /** Agendamentos da IA nascem PENDING até a empresa confirmar. */
  requireClientConfirmation: boolean;
  aiCanCancel: boolean;
  aiCanReschedule: boolean;
  aiAutoAssignProfessional: boolean;
  cancellationPolicy: string | null;
  confirmationMessage: string | null;
  cancellationMessage: string | null;
  /** Solicitar avaliação do atendimento da IA ao fim da conversa. */
  evalAfterAiService: boolean;
  /** Solicitar avaliação da experiência de agendamento após a reserva. */
  evalAfterBooking: boolean;
  /** Solicitar avaliação do serviço após a conclusão do atendimento. */
  evalAfterService: boolean;
  /** Cliente pode alterar a nota depois de enviada. */
  evalAllowEdit: boolean;
  /** Lembrete 1: minutos antes do horário (null/0 = desligado). Ex.: 1440. */
  reminderBeforeMinutes1: number | null;
  /** Lembrete 2: minutos antes do horário (null/0 = desligado). Ex.: 120. */
  reminderBeforeMinutes2: number | null;
};

const SETTINGS_SELECT = {
  timezone: true,
  defaultDurationMinutes: true,
  defaultGapMinutes: true,
  minLeadMinutes: true,
  maxDaysAhead: true,
  requireClientConfirmation: true,
  aiCanCancel: true,
  aiCanReschedule: true,
  aiAutoAssignProfessional: true,
  cancellationPolicy: true,
  confirmationMessage: true,
  cancellationMessage: true,
  evalAfterAiService: true,
  evalAfterBooking: true,
  evalAfterService: true,
  evalAllowEdit: true,
  reminderBeforeMinutes1: true,
  reminderBeforeMinutes2: true,
} as const;

/** Configurações da agenda do tenant — upsert com defaults: a linha
 * nasce no PRIMEIRO uso (nunca falta para os cálculos de slot). Dois
 * primeiros usos SIMULTÂNEOS (ex.: dois pedidos de reserva em corrida)
 * podem disputar o create — o perdedor do P2002 relê a linha vencedora. */
export async function readAgendaSettings(tenantId: string): Promise<AgendaSettingsView> {
  try {
    const row = await prisma.agendaSettings.upsert({
      where: { tenantId },
      create: { tenantId },
      update: {},
      select: SETTINGS_SELECT,
    });
    return { ...row };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // O outro chamador acabou de criar a linha — reler basta.
    const row = await prisma.agendaSettings.findUniqueOrThrow({
      where: { tenantId },
      select: SETTINGS_SELECT,
    });
    return { ...row };
  }
}

export type AgendaSettingsPatch = Partial<
  Pick<
    AgendaSettingsView,
    | 'defaultDurationMinutes'
    | 'defaultGapMinutes'
    | 'minLeadMinutes'
    | 'maxDaysAhead'
    | 'requireClientConfirmation'
    | 'aiCanCancel'
    | 'aiCanReschedule'
    | 'aiAutoAssignProfessional'
    | 'cancellationPolicy'
    | 'confirmationMessage'
    | 'cancellationMessage'
    | 'evalAfterAiService'
    | 'evalAfterBooking'
    | 'evalAfterService'
    | 'evalAllowEdit'
    | 'reminderBeforeMinutes1'
    | 'reminderBeforeMinutes2'
  >
>;

/** Salva as configurações da agenda (validações de formato na action). */
export async function saveAgendaSettings(
  tenantId: string,
  patch: AgendaSettingsPatch,
  updatedById?: string,
): Promise<AgendaSettingsView> {
  const text = (value: string | null): string | null => value?.trim() || null;
  const data = {
    ...(patch.defaultDurationMinutes !== undefined
      ? { defaultDurationMinutes: patch.defaultDurationMinutes }
      : {}),
    ...(patch.defaultGapMinutes !== undefined
      ? { defaultGapMinutes: patch.defaultGapMinutes }
      : {}),
    ...(patch.minLeadMinutes !== undefined ? { minLeadMinutes: patch.minLeadMinutes } : {}),
    ...(patch.maxDaysAhead !== undefined ? { maxDaysAhead: patch.maxDaysAhead } : {}),
    ...(patch.requireClientConfirmation !== undefined
      ? { requireClientConfirmation: patch.requireClientConfirmation }
      : {}),
    ...(patch.aiCanCancel !== undefined ? { aiCanCancel: patch.aiCanCancel } : {}),
    ...(patch.aiCanReschedule !== undefined ? { aiCanReschedule: patch.aiCanReschedule } : {}),
    ...(patch.aiAutoAssignProfessional !== undefined
      ? { aiAutoAssignProfessional: patch.aiAutoAssignProfessional }
      : {}),
    ...(patch.cancellationPolicy !== undefined
      ? { cancellationPolicy: text(patch.cancellationPolicy) }
      : {}),
    ...(patch.confirmationMessage !== undefined
      ? { confirmationMessage: text(patch.confirmationMessage) }
      : {}),
    ...(patch.cancellationMessage !== undefined
      ? { cancellationMessage: text(patch.cancellationMessage) }
      : {}),
    ...(patch.evalAfterAiService !== undefined
      ? { evalAfterAiService: patch.evalAfterAiService }
      : {}),
    ...(patch.evalAfterBooking !== undefined ? { evalAfterBooking: patch.evalAfterBooking } : {}),
    ...(patch.evalAfterService !== undefined ? { evalAfterService: patch.evalAfterService } : {}),
    ...(patch.evalAllowEdit !== undefined ? { evalAllowEdit: patch.evalAllowEdit } : {}),
    ...(patch.reminderBeforeMinutes1 !== undefined
      ? { reminderBeforeMinutes1: patch.reminderBeforeMinutes1 }
      : {}),
    ...(patch.reminderBeforeMinutes2 !== undefined
      ? { reminderBeforeMinutes2: patch.reminderBeforeMinutes2 }
      : {}),
  };
  // Mesma corrida de primeiro uso do read: perdedor do P2002 refaz como
  // update (a linha já existe — last-write-wins continua valendo).
  try {
    const row = await prisma.agendaSettings.upsert({
      where: { tenantId },
      create: { tenantId, ...data },
      update: { ...data, ...(updatedById ? { updatedById } : {}) },
      select: SETTINGS_SELECT,
    });
    return { ...row };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const row = await prisma.agendaSettings.update({
      where: { tenantId },
      data: { ...data, ...(updatedById ? { updatedById } : {}) },
      select: SETTINGS_SELECT,
    });
    return { ...row };
  }
}

/** Duração de atendimento válida (múltiplo de 30, 30–720)? */
export function validateDurationMinutes(value: number): string | null {
  if (!Number.isInteger(value) || value < SLOT_MINUTES || value > MAX_DURATION_MINUTES) {
    return `A duração precisa ser de 30 a ${MAX_DURATION_MINUTES} minutos.`;
  }
  if (value % SLOT_MINUTES !== 0) {
    return 'A duração precisa ser múltipla de 30 minutos.';
  }
  return null;
}

/** Duração DERIVADA (serviço/profissional/config) → múltiplo de 30 por
 * ARREDONDAMENTO PARA CIMA: a grade é de 30 min e o atendimento não pode
 * vazar do slot — 40 min ocupa 60 min de grade. Durações explícitas do
 * chamador são VALIDADAS (não arredondadas): erro honesto em vez de
 * mudar o pedido em silêncio. */
export function snapDurationToGrid(value: number): number {
  return Math.min(
    MAX_DURATION_MINUTES,
    Math.max(SLOT_MINUTES, Math.ceil(value / SLOT_MINUTES) * SLOT_MINUTES),
  );
}

// ─── Bloqueios (profissional + empresa) — helpers puros ────────────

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
  // Dia inteiro: campos ausentes (undefined) ou null — o contrato é
  // "null = feriado de dia inteiro" e o chamador pode nem enviar.
  const fullDay =
    (startMinutes === null || startMinutes === undefined) &&
    (endMinutes === null || endMinutes === undefined);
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

/** Uma faixa [start, end) com duração variável (agendamentos e bloqueios
 * usam a MESMA representação — comparações de sobreposição ficam únicas). */
export type MinuteRange = { start: number; end: number };

/** O agendamento/bloqueio [start, end) sobrepõe o candidato [start,
 * start+duration)? Sem `gap`: conflito puro (bloqueios). */
export function overlapsRange(
  ranges: readonly MinuteRange[],
  start: number,
  duration: number,
): boolean {
  const end = start + duration;
  return ranges.some((range) => start < range.end && range.start < end);
}

/** O candidato [start, start+duration) conflita com algum agendamento,
 * respeitando `gap` minutos de intervalo ENTRE atendimentos? A faixa de
 * cada agendamento expande dos DOIS lados: o próximo só começa `gap`
 * depois do anterior e só termina `gap` antes do seguinte. */
export function conflictsWithAppointments(
  ranges: readonly MinuteRange[],
  start: number,
  duration: number,
  gap: number,
): boolean {
  const end = start + duration;
  return ranges.some((range) => start < range.end + gap && range.start - gap < end);
}

/** Faixas bloqueadas do profissional (ou da agenda geral) NA data —
/// bloqueios do profissional + bloqueios da EMPRESA (feriados valem para
/// todos). Dia inteiro = [0, 1440). */
async function getBlockedRanges(
  tenantId: string,
  dateStr: string,
  professionalId?: string,
): Promise<MinuteRange[]> {
  const [professionalBlocks, tenantBlocks] = await Promise.all([
    professionalId
      ? prisma.professionalBlock.findMany({
          where: { tenantId, professionalId, date: dateStr },
          select: { startMinutes: true, endMinutes: true },
        })
      : Promise.resolve([] as { startMinutes: number | null; endMinutes: number | null }[]),
    prisma.tenantBlock.findMany({
      where: { tenantId, date: dateStr },
      select: { startMinutes: true, endMinutes: true },
    }),
  ]);
  return [...professionalBlocks, ...tenantBlocks].map((block) => ({
    start: block.startMinutes ?? 0,
    end: block.endMinutes ?? 1440,
  }));
}

/** Faixas ocupadas por agendamentos (excluindo CANCELLED — cancelamento
 * suave libera o slot). Com profissional: ocupam o horário os
 * agendamentos DELE e os gerais (NULL); sem: só os gerais. */
async function getOccupiedRanges(
  db: Prisma.TransactionClient | typeof prisma,
  tenantId: string,
  dateStr: string,
  professionalId?: string,
): Promise<MinuteRange[]> {
  const rows = await db.appointment.findMany({
    where: {
      tenantId,
      date: dateStr,
      status: { not: 'CANCELLED' },
      ...(professionalId
        ? { OR: [{ professionalId }, { professionalId: null }] }
        : { professionalId: null }),
    },
    select: { startMinutes: true, durationMinutes: true },
  });
  return rows.map((row) => ({
    start: row.startMinutes,
    end: row.startMinutes + (row.durationMinutes ?? SLOT_MINUTES),
  }));
}

// ─── Vínculos profissional↔serviço (elegibilidade + overrides) ─────

/** Vínculo ATIVO de um profissional com um serviço. */
export type ActiveServiceLink = {
  serviceId: string;
  available: boolean;
  durationMinutes: number | null;
  gapMinutes: number | null;
  priceCents: number | null;
};

/**
 * Elegibilidade de um profissional para um serviço (spec: a IA não pode
 * oferecer um profissional só porque ele pertence à empresa). Regra:
 * - sem serviceId → elegível (não há procedimento a validar);
 * - profissional SEM vínculos ativos → atende qualquer serviço (legado);
 * - com vínculos ativos → só os vínculos contam, e o vínculo do serviço
 *   precisa estar com available=true (status INACTIVE já foi filtrado na
 *   leitura — vínculos inativos não dão elegibilidade).
 * Devolve também o vínculo para os OVERRIDES de duração/intervalo/preço
 * (valores do vínculo substituem o padrão apenas quando preenchidos).
 */
export function resolveServiceLink(
  links: readonly ActiveServiceLink[],
  serviceId: string | undefined,
): { eligible: boolean; link?: ActiveServiceLink } {
  if (!serviceId) return { eligible: true };
  if (links.length === 0) return { eligible: true };
  const link = links.find((item) => item.serviceId === serviceId);
  if (!link) return { eligible: false };
  return { eligible: link.available, link };
}

const SERVICE_LINK_SELECT = {
  serviceId: true,
  available: true,
  durationMinutes: true,
  gapMinutes: true,
  priceCents: true,
} as const;

// ─── Grade semanal ─────────────────────────────────────────────────

export type AvailabilityWindowLike = {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
};

/**
 * Slots livres derivados das janelas do dia — função PURA (unit-testável
 * com `now` injetado). Janelas sobrepostas deduplicam (Set). Data passada
 * → vazio; data de HOJE (Brasília) filtra os horários que já passaram.
 * Com `durationMinutes`, só entram slots que cabem INTEIROS na janela
 * (start + duração ≤ fim) — a duração do atendimento é respeitada.
 */
export function generateSlotsForDay(
  windows: readonly AvailabilityWindowLike[],
  dateStr: string,
  now?: Date,
  durationMinutes: number = SLOT_MINUTES,
): string[] {
  const today = getBrazilDateParts(now);
  if (dateStr < today.date) return [];
  const weekday = weekdayOfDate(dateStr);
  const slots = new Set<number>();
  for (const window of windows) {
    if (window.dayOfWeek !== weekday) continue;
    for (
      let start = window.startMinutes;
      start + durationMinutes <= window.endMinutes;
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

// ─── Horários livres (configurações + bloqueios + ocupação) ────────

export type SlotQueryOptions = {
  /** Slots do PROFISSIONAL (grade própria com fallback geral + bloqueios).
   * Sem ele: slots da agenda GERAL (professionalId NULL). */
  professionalId?: string;
  /** Serviço a encaixar: restringe a elegibilidade do profissional pelo
   * vínculo e usa duração/intervalo do vínculo (override) → serviço →
   * profissional → agenda. */
  serviceId?: string;
  now?: Date;
  /** Duração do atendimento a encaixar (default: configuração da agenda;
   * do profissional quando ele define a própria). */
  durationMinutes?: number;
  /** Intervalo entre atendimentos (default: configuração da agenda; do
   * profissional quando ele define o próprio). */
  gapMinutes?: number;
};

/** Data fora do horizonte configurado (maxDaysAhead > 0)? */
function beyondMaxDaysAhead(today: string, dateStr: string, maxDaysAhead: number): boolean {
  return maxDaysAhead > 0 && dateStr > addDaysToDate(today, maxDaysAhead);
}

/**
 * Horários livres de UMA data: slots das janelas (cabendo a duração
 * inteira) menos agendamentos/bloqueios, respeitando antecedência mínima
 * e horizonte máximo das configurações. Agendamento geral só ocupa o slot
 * geral; agendamento de profissional ocupa o slot dele E o geral (um
 * agendamento sem profissional toma o horário para qualquer um).
 */
export async function getAvailableSlots(
  tenantId: string,
  dateStr: string,
  opts: SlotQueryOptions = {},
): Promise<string[]> {
  const { professionalId, now, serviceId } = opts;
  const settings = await readAgendaSettings(tenantId);

  // Duração/intervalo: explícito > vínculo (override) > serviço >
  // profissional > configuração da agenda.
  let durationMinutes = opts.durationMinutes ?? settings.defaultDurationMinutes;
  let gapMinutes = opts.gapMinutes ?? settings.defaultGapMinutes;
  let professional: {
    defaultDurationMinutes: number | null;
    gapMinutes: number | null;
    serviceLinks: ActiveServiceLink[];
  } | null = null;
  if (professionalId) {
    professional = await prisma.professional.findFirst({
      where: { id: professionalId, tenantId },
      select: {
        defaultDurationMinutes: true,
        gapMinutes: true,
        serviceLinks: { where: { status: 'ACTIVE' }, select: SERVICE_LINK_SELECT },
      },
    });
    if (opts.durationMinutes === undefined && professional) {
      durationMinutes = professional.defaultDurationMinutes ?? settings.defaultDurationMinutes;
    }
    if (opts.gapMinutes === undefined && professional) {
      gapMinutes = professional.gapMinutes ?? settings.defaultGapMinutes;
    }
  }
  if (serviceId) {
    const service = await prisma.service.findFirst({
      where: { id: serviceId, tenantId, active: true },
      select: { durationMinutes: true, gapMinutes: true },
    });
    const link = professional
      ? resolveServiceLink(professional.serviceLinks, serviceId).link
      : undefined;
    if (opts.durationMinutes === undefined) {
      durationMinutes = link?.durationMinutes ?? service?.durationMinutes ?? durationMinutes;
    }
    if (opts.gapMinutes === undefined) {
      gapMinutes = link?.gapMinutes ?? service?.gapMinutes ?? gapMinutes;
    }
  }
  // Duração de serviço/profissional (não múltipla de 30) encaixa na grade
  // arredondando para CIMA — 40 min ocupam 60 min de grade.
  durationMinutes = snapDurationToGrid(durationMinutes);
  if (!Number.isInteger(gapMinutes) || gapMinutes < 0) gapMinutes = 0;

  const today = getBrazilDateParts(now);
  if (dateStr < today.date || beyondMaxDaysAhead(today.date, dateStr, settings.maxDaysAhead)) {
    return [];
  }

  const windows = await getAvailabilityWindows(tenantId, professionalId);
  const free = generateSlotsForDay(windows, dateStr, now, durationMinutes);

  const [occupied, blocked] = await Promise.all([
    getOccupiedRanges(prisma, tenantId, dateStr, professionalId),
    getBlockedRanges(tenantId, dateStr, professionalId),
  ]);

  const lead = dateStr === today.date ? settings.minLeadMinutes : 0;
  return free.filter((label) => {
    const minutes = timeLabelToMinutes(label);
    if (lead > 0 && minutes < today.minutes + lead) return false;
    if (overlapsRange(blocked, minutes, durationMinutes)) return false;
    return !conflictsWithAppointments(occupied, minutes, durationMinutes, gapMinutes);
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
  const settings = await readAgendaSettings(tenantId);
  const { now } = opts;
  const today = getBrazilDateParts(now);
  const result: AvailableDay[] = [];
  for (let offset = 0; offset < days; offset++) {
    const dateStr = addDaysToDate(today.date, offset);
    if (beyondMaxDaysAhead(today.date, dateStr, settings.maxDaysAhead)) break;
    const horarios = (
      await getAvailableSlots(tenantId, dateStr, { ...opts, ...(now ? { now } : {}) })
    ).slice(0, 12);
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
 * regra de bookAppointment) e usa a duração do serviço. Tenant sem
 * profissionais ativos → agenda geral (professionals: [] em todos os
 * slots).
 */
export async function getAvailableSlotsWithProfessionals(
  tenantId: string,
  dateStr: string,
  opts: { serviceId?: string; now?: Date } = {},
): Promise<SlotWithProfessionals[]> {
  const professionals = await prisma.professional.findMany({
    where: { tenantId, active: true },
    select: {
      id: true,
      name: true,
      defaultDurationMinutes: true,
      serviceLinks: { where: { status: 'ACTIVE' }, select: SERVICE_LINK_SELECT },
    },
    orderBy: { name: 'asc' },
  });
  if (professionals.length === 0) {
    const general = await getAvailableSlots(tenantId, dateStr, opts);
    return general.map((time) => ({ time, professionals: [] }));
  }

  const byTime = new Map<string, { id: string; name: string }[]>();
  for (const professional of professionals) {
    // Elegibilidade pelo vínculo ATIVO (sem vínculos = atende tudo; com
    // vínculos = só os vinculados e disponíveis) — mesma regra de
    // bookAppointment.
    if (!resolveServiceLink(professional.serviceLinks, opts.serviceId).eligible) {
      continue;
    }
    // Duração/intervalo ficam por conta de getAvailableSlots: com o
    // serviceId ela resolve vínculo (override) > serviço > profissional >
    // agenda — a duração do SERVIÇO vence a do profissional (o cliente
    // escolhe o serviço; é ele que precisa caber no slot).
    const slots = await getAvailableSlots(tenantId, dateStr, {
      professionalId: professional.id,
      ...(opts.serviceId ? { serviceId: opts.serviceId } : {}),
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

/**
 * Por que uma data NÃO tem horários livres — diagnóstico em pt-BR para
 * cliente (painel, link público e IA). Cada motivo responde o que falta
 * fazer: vincular serviço a profissional, definir grade, antecedência
 * mínima, dia bloqueado etc. Lista vazia = a data TEM horários (ou nada
 * de errado a apontar — confira os slots).
 */
export async function explainNoSlots(
  tenantId: string,
  dateStr: string,
  opts: {
    serviceId?: string;
    professionalId?: string;
    now?: Date;
    /** 'owner' (painel: instrução do que falta fazer) | 'client' (link
     * público: linguagem de cliente, nunca instrução para o dono). */
    audience?: 'owner' | 'client';
  } = {},
): Promise<string[]> {
  const reasons: string[] = [];
  const today = getBrazilDateParts(opts.now);
  const forClient = opts.audience === 'client';

  if (dateStr < today.date) {
    return ['essa data já passou — escolha uma data futura'];
  }

  const settings = await readAgendaSettings(tenantId);

  // 1. Serviço: existe, ativo e é agendável (produto puro não agenda).
  if (opts.serviceId) {
    const service = await prisma.service.findFirst({
      where: { id: opts.serviceId, tenantId },
      select: { kind: true, active: true },
    });
    if (!service || !service.active) {
      return [
        forClient
          ? 'esse serviço não está mais disponível'
          : 'esse serviço não está disponível para agendamento',
      ];
    }
    if (service.kind === 'PRODUCT') {
      return ['esse item é um produto e não pode ser agendado'];
    }
  } else {
    const activeSchedulable = await prisma.service.count({
      where: {
        tenantId,
        active: true,
        kind: { in: ['SERVICE', 'BOTH'] },
      },
    });
    if (activeSchedulable === 0) {
      reasons.push(
        forClient
          ? 'a agenda desta empresa ainda está em preparação — tente de novo em breve'
          : 'a empresa ainda não tem serviço ativo — cadastre um serviço no catálogo',
      );
    }
  }

  // 2. Profissional: existe, ativo e atende o serviço (vínculo).
  const activeProfessionals = await prisma.professional.findMany({
    where: { tenantId, active: true },
    select: {
      id: true,
      serviceLinks: { where: { status: 'ACTIVE' }, select: SERVICE_LINK_SELECT },
    },
  });
  if (opts.professionalId) {
    const professional = activeProfessionals.find((item) => item.id === opts.professionalId);
    if (!professional) {
      reasons.push('esse profissional não está disponível — escolha outro');
    } else if (!resolveServiceLink(professional.serviceLinks, opts.serviceId).eligible) {
      reasons.push(
        forClient
          ? 'esse profissional não atende este serviço — escolha outro profissional'
          : 'esse profissional não atende este serviço — vincule o serviço a ele na aba Profissionais',
      );
    }
  } else if (activeProfessionals.length > 0) {
    const anyEligible = activeProfessionals.some(
      (item) => resolveServiceLink(item.serviceLinks, opts.serviceId).eligible,
    );
    if (!anyEligible) {
      reasons.push(
        forClient
          ? 'este serviço ainda não tem profissional disponível — tente outro serviço ou fale direto pelo WhatsApp'
          : 'nenhum profissional atende este serviço — vincule o serviço a um profissional na aba Profissionais',
      );
    }
  }

  // 3. Grade semanal do dia.
  const weekday = weekdayOfDate(dateStr);
  const windows = await getAvailabilityWindows(tenantId, opts.professionalId);
  const dayWindows = windows.filter((window) => window.dayOfWeek === weekday);
  if (dayWindows.length === 0) {
    if (!opts.professionalId && activeProfessionals.length > 0) {
      // Sem grade GERAL: a empresa pode atender só por grade de profissional.
      const anyProfessionalHasDay = await prisma.availabilityWindow.count({
        where: { tenantId, dayOfWeek: weekday, professionalId: { not: null } },
      });
      if (forClient) {
        reasons.push(
          `não há horários disponíveis em ${WEEKDAY_LABELS_PT[weekday] ?? 'este dia'} — tente outro dia ou fale direto pelo WhatsApp`,
        );
      } else {
        reasons.push(
          anyProfessionalHasDay > 0
            ? `escolha um profissional para ver os horários dele em ${WEEKDAY_LABELS_PT[weekday] ?? 'este dia'}`
            : `a agenda não tem horários de atendimento definidos para ${WEEKDAY_LABELS_PT[weekday] ?? 'este dia'} — defina a grade semanal`,
        );
      }
    } else if (opts.professionalId) {
      reasons.push(
        forClient
          ? `não há horários com este profissional em ${WEEKDAY_LABELS_PT[weekday] ?? 'este dia'} — tente outro dia ou outro profissional`
          : `esse profissional não tem horários de atendimento definidos para ${WEEKDAY_LABELS_PT[weekday] ?? 'este dia'} — defina a grade dele`,
      );
    } else {
      reasons.push(
        forClient
          ? `não há horários disponíveis em ${WEEKDAY_LABELS_PT[weekday] ?? 'este dia'} — tente outro dia`
          : `a agenda não tem horários de atendimento definidos para ${WEEKDAY_LABELS_PT[weekday] ?? 'este dia'} — defina a grade semanal`,
      );
    }
  }

  // 4. Horizonte e antecedência.
  if (beyondMaxDaysAhead(today.date, dateStr, settings.maxDaysAhead)) {
    reasons.push(
      `a empresa recebe agendamentos com até ${settings.maxDaysAhead} dias de antecedência`,
    );
  }
  if (
    dateStr === today.date &&
    settings.minLeadMinutes > 0 &&
    !generateSlotsForDay(dayWindows, dateStr, opts.now).some(
      (time) => timeLabelToMinutes(time) > today.minutes + settings.minLeadMinutes,
    )
  ) {
    const hours = Math.floor(settings.minLeadMinutes / 60);
    const minutes = settings.minLeadMinutes % 60;
    const label =
      hours > 0 && minutes > 0
        ? `${hours}h${String(minutes).padStart(2, '0')}`
        : hours > 0
          ? `${hours}h`
          : `${minutes} min`;
    reasons.push(`a antecedência mínima para agendar é de ${label}`);
  }

  // 5. Bloqueios do dia (empresa ou profissional) com o motivo cadastrado.
  const [tenantBlocks, professionalBlocks] = await Promise.all([
    prisma.tenantBlock.findMany({
      where: { tenantId, date: dateStr },
      select: { startMinutes: true, endMinutes: true, reason: true },
    }),
    opts.professionalId
      ? prisma.professionalBlock.findMany({
          where: { tenantId, professionalId: opts.professionalId, date: dateStr },
          select: { startMinutes: true, endMinutes: true, reason: true },
        })
      : Promise.resolve(
          [] as { startMinutes: number | null; endMinutes: number | null; reason: string | null }[],
        ),
  ]);
  for (const block of [...tenantBlocks, ...professionalBlocks]) {
    if (block.startMinutes === null && block.endMinutes === null) {
      reasons.push(
        block.reason?.trim() ? `dia bloqueado: ${block.reason.trim()}` : 'dia bloqueado',
      );
    }
  }

  return [...new Set(reasons)];
}

// ─── Agendamento (reserva com proteção de corrida) ─────────────────

export type BookAppointmentInput = {
  date: string; // 'YYYY-MM-DD'
  time: string; // 'HH:MM' alinhado a 30 min
  contactId?: string;
  conversationId?: string;
  serviceId?: string;
  /** Profissional que atende. Tenant com profissionais ATIVOS exige um —
   * exceto quando a IA auto-atribui (configuração da agenda). */
  professionalId?: string;
  /** Nome do cliente para exibição quando não há contato vinculado. */
  clientName?: string;
  /** Nome do serviço para exibição (a tool resolve antes de chamar). */
  serviceName?: string;
  /** Duração em minutos (múltiplo de 30; default: vínculo do serviço >
   * serviço > profissional > configuração da agenda). */
  durationMinutes?: number;
  /** Telefone do cliente quando não há contato vinculado. */
  clientPhone?: string;
  /** Observações internas (nunca vão para a IA/cliente). */
  internalNotes?: string;
  /** Motivo do atendimento coletado pela IA (pré-prontuário — fonte única
   * junto com clientObservations, nunca duplicado no PreChart). */
  clientReason?: string;
  /** Observações iniciais do cliente coletadas pela IA (pré-prontuário). */
  clientObservations?: string;
  /** Origem da reserva (default PANEL). */
  origin?: 'AI' | 'PANEL' | 'INTEGRATION' | 'PUBLIC';
  /** Status inicial (default: CONFIRMED; a IA vira PENDING quando a
   * empresa exige confirmação do cliente). */
  status?: 'PENDING' | 'CONFIRMED';
  /** Usuário do painel que fez a reserva (para o histórico). */
  createdById?: string;
};

export type BookAppointmentResult =
  { ok: true; appointmentId: string; date: string; time: string } | { ok: false; error: string };

/** Erro interno: o slot foi ocupado ENTRE a checagem e o create (corrida
 * — o retry do nível Serializable re-checa e chega aqui de novo; P2002
 * cobre a corrida do MESMO horário). */
class SlotTakenError extends Error {
  constructor() {
    super('slot ocupado em corrida');
    this.name = 'SlotTakenError';
  }
}

/**
 * Valida o slot candidato contra grade, bloqueios e ocupação — a MESMA
 * função roda na pré-checagem e DENTRO da transação de reserva (a
 * re-validação imediatamente antes do create é a regra anti-conflito).
 * Devolve a mensagem de erro em pt-BR ou null quando o slot é válido.
 */
async function validateBookingSlot(
  db: Prisma.TransactionClient | typeof prisma,
  tenantId: string,
  input: {
    date: string;
    startMinutes: number;
    durationMinutes: number;
    gapMinutes: number;
    professionalId?: string;
  },
): Promise<string | null> {
  const { date, startMinutes, durationMinutes, gapMinutes, professionalId } = input;
  const weekday = weekdayOfDate(date);

  const windows = await getAvailabilityWindows(tenantId, professionalId);
  const insideWindow = windows.some(
    (window) =>
      window.dayOfWeek === weekday &&
      startMinutes >= window.startMinutes &&
      startMinutes + durationMinutes <= window.endMinutes,
  );
  if (!insideWindow) {
    return 'horário fora do horário de atendimento da empresa';
  }

  const [occupied, blocked] = await Promise.all([
    getOccupiedRanges(db, tenantId, date, professionalId),
    getBlockedRanges(tenantId, date, professionalId),
  ]);
  if (overlapsRange(blocked, startMinutes, durationMinutes)) {
    return professionalId
      ? 'esse horário não está disponível para este profissional'
      : 'esse horário não está disponível';
  }
  if (conflictsWithAppointments(occupied, startMinutes, durationMinutes, gapMinutes)) {
    return 'esse horário não está disponível';
  }
  return null;
}

/** Histórico + auditoria do agendamento (best-effort — nunca derrubam a
 * reserva; o histórico do CREATE entra na transação por consistência). */
async function createAppointmentNotificationAndAudit(
  tenantId: string,
  input: {
    appointmentId: string;
    date: string;
    time: string;
    clientName?: string;
    serviceName?: string;
    professionalName: string | null;
    conversationId?: string;
  },
): Promise<void> {
  const weekday = weekdayOfDate(input.date);
  try {
    const clientLabel = input.clientName?.trim() || 'Cliente';
    const serviceSuffix = input.serviceName?.trim() ? ` — ${input.serviceName.trim()}` : '';
    const professionalSuffix = input.professionalName ? ` com ${input.professionalName}` : '';
    await prisma.notification.create({
      data: {
        tenantId,
        kind: 'APPOINTMENT_BOOKED',
        title: 'Agendamento confirmado',
        body: `${clientLabel} marcou para ${WEEKDAY_LABELS_PT[weekday]}, ${formatBrazilDate(input.date)} às ${input.time}${serviceSuffix}${professionalSuffix}.`,
        link: '/painel/agenda',
        appointmentId: input.appointmentId,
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
        metadata: {
          appointmentId: input.appointmentId,
          source: input.conversationId ? 'whatsapp' : 'panel',
        },
      },
    });
  } catch (error) {
    console.warn('[agenda] falha ao auditar agendamento:', error);
  }
}

/**
 * Marca um horário (confirmado na hora, ou PENDING quando a configuração
 * exige confirmação da empresa). Proteções de corrida:
 * - índices únicos parciais (status ≠ CANCELLED) → P2002 para o MESMO
 *   slot (profissional × profissional idêntico; geral × geral);
 * - profissional × geral: o par (NULL, X) não colide em índice — a
 *   transação Serializable + re-validação do slot fecha essa corrida (o
 *   retry enxerga a linha vencedora e devolve 'ocupado').
 * Notificação no sino + auditoria são best-effort — nunca derrubam o
 * agendamento.
 */
export async function bookAppointment(
  tenantId: string,
  input: BookAppointmentInput,
  now?: Date,
): Promise<BookAppointmentResult> {
  const settings = await readAgendaSettings(tenantId);
  const today = getBrazilDateParts(now);

  if (input.date < today.date) return { ok: false, error: 'essa data já passou' };
  if (settings.maxDaysAhead > 0 && input.date > addDaysToDate(today.date, settings.maxDaysAhead)) {
    return { ok: false, error: 'essa data está além do limite de agendamento da empresa' };
  }
  const startMinutes = timeLabelToMinutes(input.time);
  if (input.date === today.date && startMinutes <= today.minutes + settings.minLeadMinutes) {
    return {
      ok: false,
      error:
        settings.minLeadMinutes > 0
          ? 'esse horário não respeita a antecedência mínima para agendar'
          : 'esse horário já passou hoje',
    };
  }

  // Serviço informado tem que ser DO tenant — defesa em profundidade: a
  // action do painel já verifica, mas o núcleo também serve o worker de
  // IA; nunca confiar no chamador para autorizar escopo (anti-IDOR).
  let serviceDuration: number | null = null;
  let serviceGap: number | null = null;
  if (input.serviceId) {
    const service = await prisma.service.findFirst({
      where: { id: input.serviceId, tenantId, active: true },
      select: { id: true, kind: true, durationMinutes: true, gapMinutes: true },
    });
    if (!service) return { ok: false, error: 'esse serviço não pertence à sua empresa' };
    // Item de catálogo marcado só como PRODUTO não gera agendamento —
    // nunca transformar produto em atendimento.
    if (service.kind === 'PRODUCT') {
      return { ok: false, error: 'esse item é um produto e não pode ser agendado' };
    }
    serviceDuration = service.durationMinutes;
    serviceGap = service.gapMinutes;
  }

  // Profissional: valida existência/ativo, elegibilidade pelo vínculo e
  // resolve duração/intervalo próprios (explícito > vínculo > serviço >
  // profissional > configuração da agenda).
  let professionalName: string | null = null;
  let professionalId: string | undefined = input.professionalId;
  let durationMinutes = input.durationMinutes;
  let gapMinutes = settings.defaultGapMinutes;
  if (professionalId) {
    const professional = await prisma.professional.findFirst({
      where: { id: professionalId, tenantId, active: true },
      select: {
        name: true,
        defaultDurationMinutes: true,
        gapMinutes: true,
        serviceLinks: { where: { status: 'ACTIVE' }, select: SERVICE_LINK_SELECT },
      },
    });
    if (!professional) return { ok: false, error: 'profissional não encontrado ou inativo' };
    professionalName = professional.name;
    // Elegibilidade: sem vínculos ativos = atende tudo; com vínculos = só
    // os vinculados e disponíveis.
    const eligibility = resolveServiceLink(professional.serviceLinks, input.serviceId);
    if (!eligibility.eligible) {
      return { ok: false, error: 'esse serviço não é atendido por este profissional' };
    }
    durationMinutes =
      durationMinutes ??
      eligibility.link?.durationMinutes ??
      serviceDuration ??
      professional.defaultDurationMinutes ??
      undefined;
    gapMinutes =
      eligibility.link?.gapMinutes ??
      serviceGap ??
      professional.gapMinutes ??
      settings.defaultGapMinutes;
  } else {
    const hasProfessionals = await prisma.professional.count({
      where: { tenantId, active: true },
    });
    if (hasProfessionals > 0) {
      if (input.origin !== 'AI' || !settings.aiAutoAssignProfessional) {
        return {
          ok: false,
          error: 'esta empresa atende por profissionais — informe qual profissional vai atender',
        };
      }
      // Auto-atribuição (IA): o PRIMEIRO profissional ativo elegível com o
      // slot livre atende — a validação completa roda para cada candidato.
      const candidates = await prisma.professional.findMany({
        where: { tenantId, active: true },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          defaultDurationMinutes: true,
          gapMinutes: true,
          serviceLinks: { where: { status: 'ACTIVE' }, select: SERVICE_LINK_SELECT },
        },
      });
      for (const candidate of candidates) {
        const eligibility = resolveServiceLink(candidate.serviceLinks, input.serviceId);
        if (!eligibility.eligible) continue;
        const candidateDuration =
          input.durationMinutes ??
          eligibility.link?.durationMinutes ??
          serviceDuration ??
          candidate.defaultDurationMinutes ??
          settings.defaultDurationMinutes;
        const candidateGap =
          eligibility.link?.gapMinutes ??
          serviceGap ??
          candidate.gapMinutes ??
          settings.defaultGapMinutes;
        const error = await validateBookingSlot(prisma, tenantId, {
          date: input.date,
          startMinutes,
          durationMinutes: candidateDuration,
          gapMinutes: candidateGap,
          professionalId: candidate.id,
        });
        if (error === null) {
          professionalId = candidate.id;
          professionalName = candidate.name;
          durationMinutes = candidateDuration;
          gapMinutes = candidateGap;
          break;
        }
      }
      if (!professionalId) {
        return { ok: false, error: 'nenhum profissional está disponível nesse horário' };
      }
    } else {
      durationMinutes = durationMinutes ?? serviceDuration ?? undefined;
    }
  }
  durationMinutes = durationMinutes ?? settings.defaultDurationMinutes;
  // Duração EXPLÍCITA do chamador: validação estrita (erro honesto).
  // Duração DERIVADA (serviço/profissional/config): encaixa na grade de 30
  // min arredondando para cima — 40 min ocupam 60 min de grade.
  if (input.durationMinutes !== undefined) {
    const durationError = validateDurationMinutes(durationMinutes);
    if (durationError) return { ok: false, error: 'duração de atendimento inválida' };
  } else {
    durationMinutes = snapDurationToGrid(durationMinutes);
  }

  // Pré-checagem do slot (fora da transação — a re-validação DENTRO é a
  // proteção final; esta evita abrir transação para o caso comum).
  const preError = await validateBookingSlot(prisma, tenantId, {
    date: input.date,
    startMinutes,
    durationMinutes,
    gapMinutes,
    ...(professionalId ? { professionalId } : {}),
  });
  if (preError) {
    return {
      ok: false,
      error:
        preError === 'esse horário não está disponível'
          ? 'esse horário não está disponível'
          : preError,
    };
  }

  const origin = input.origin ?? 'PANEL';
  const requiresConfirmation =
    (origin === 'AI' || origin === 'PUBLIC') && settings.requireClientConfirmation;
  const status = input.status ?? (requiresConfirmation ? 'PENDING' : 'CONFIRMED');

  let appointmentId: string;
  try {
    const appointment = await withSerializableRetry(async (tx) => {
      const recheck = await validateBookingSlot(tx, tenantId, {
        date: input.date,
        startMinutes,
        durationMinutes,
        gapMinutes,
        ...(professionalId ? { professionalId } : {}),
      });
      if (recheck) throw new SlotTakenError();
      return tx.appointment.create({
        data: {
          tenantId,
          date: input.date,
          startMinutes,
          durationMinutes,
          status,
          // Link "meu agendamento" (remarcar/cancelar sozinho) — token
          // aleatório não derivado do id (não é adivinhável).
          clientToken: randomBytes(16).toString('hex'),
          origin,
          ...(input.contactId ? { contactId: input.contactId } : {}),
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          ...(input.serviceId ? { serviceId: input.serviceId } : {}),
          ...(professionalId ? { professionalId } : {}),
          // Nome do cliente em texto livre quando não há contato vinculado
          // (ex.: agendamento pelo chat da IA do painel).
          ...(input.clientName && !input.contactId ? { notes: input.clientName } : {}),
          ...(input.clientPhone && !input.contactId ? { clientPhone: input.clientPhone } : {}),
          ...(input.internalNotes?.trim() ? { internalNotes: input.internalNotes.trim() } : {}),
          ...(input.clientReason?.trim() ? { clientReason: input.clientReason.trim() } : {}),
          ...(input.clientObservations?.trim()
            ? { clientObservations: input.clientObservations.trim() }
            : {}),
          ...(input.createdById ? { createdById: input.createdById } : {}),
          history: {
            create: {
              tenantId,
              kind: 'CREATED',
              toValue: `${input.date} ${input.time}`,
              actorSource:
                origin === 'AI' ? 'IA' : origin === 'PUBLIC' ? 'Página pública' : 'Painel',
              ...(input.createdById ? { actorUserId: input.createdById } : {}),
            },
          },
        },
        select: { id: true },
      });
    });
    appointmentId = appointment.id;
  } catch (error) {
    if (error instanceof SlotTakenError) {
      return { ok: false, error: 'esse horário acabou de ser ocupado' };
    }
    if (isUniqueViolation(error)) return { ok: false, error: 'esse horário acabou de ser ocupado' };
    throw error;
  }

  await createAppointmentNotificationAndAudit(tenantId, {
    appointmentId,
    date: input.date,
    time: input.time,
    ...(input.clientName ? { clientName: input.clientName } : {}),
    ...(input.serviceName ? { serviceName: input.serviceName } : {}),
    professionalName,
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
  });

  // Pré-prontuário automático (spec out/2026): nasce SÓ quando o backend
  // confirma o agendamento da IA de verdade — CONFIRMADO direto na reserva
  // (o PENDING espera a transição de confirmação abaixo). Melhor esforço:
  // falha NUNCA derruba a reserva (o retry/notificação ficam na fila).
  if (origin === 'AI' && status === 'CONFIRMED') {
    try {
      await ensurePreChartForConfirmedAppointment(tenantId, appointmentId);
    } catch (error) {
      console.warn('[agenda] falha no hook de pré-prontuário:', error);
    }
  }
  return { ok: true, appointmentId, date: input.date, time: input.time };
}

// ─── Cancelamento / remarcação / status (com histórico) ────────────

export type AppointmentActor = {
  /** Usuário do painel que fez a mudança (histórico + auditoria). */
  actorUserId?: string;
  /** Texto exibível de quem fez ('IA', 'Painel', 'Sistema'). */
  actorSource?: string;
};

/**
 * Cancela um agendamento: status CANCELLED + canceledAt (a linha FICA
 * para o histórico e o slot libera — os cálculos de disponibilidade
 * ignoram CANCELLED) + DELETE da notificação vinculada (o sino não pode
 * mostrar agendamento cancelado) + histórico + auditoria. Retorna false
 * quando o agendamento não é deste tenant ou já está cancelado.
 */
export async function cancelAppointment(
  tenantId: string,
  appointmentId: string,
  actor: AppointmentActor = {},
): Promise<boolean> {
  const existing = await prisma.appointment.findFirst({
    where: { id: appointmentId, tenantId },
    select: { id: true, status: true },
  });
  if (!existing || existing.status === 'CANCELLED') return false;

  await prisma.appointment.update({
    where: { id: appointmentId },
    data: {
      status: 'CANCELLED',
      canceledAt: new Date(),
      ...(actor.actorUserId ? { canceledById: actor.actorUserId } : {}),
      history: {
        create: {
          tenantId,
          kind: 'CANCELLED',
          fromValue: existing.status,
          ...(actor.actorSource ? { actorSource: actor.actorSource } : {}),
          ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
        },
      },
    },
  });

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
  // Lista de espera: avisa quem aguardava a data do slot liberado.
  // Import dinâmico evita o ciclo reminders→scheduling-core (a lib de
  // lembretes importa este módulo) e a falha NUNCA desfaz o cancelamento.
  try {
    const { notifyWaitlist } = await import('@/lib/agenda/client-booking');
    const existing = await prisma.appointment.findUnique({
      where: { id: appointmentId },
      select: { date: true, serviceId: true },
    });
    if (existing) {
      await notifyWaitlist(tenantId, existing.date, existing.serviceId ?? undefined);
    }
  } catch (error) {
    console.warn('[agenda] falha ao avisar lista de espera:', error);
  }
  return true;
}

export type RescheduleAppointmentResult =
  { ok: true; appointmentId: string; date: string; time: string } | { ok: false; error: string };

/**
 * Remarca um agendamento: valida e cria o NOVO slot na MESMA transação
 * que cancela o antigo — falha no novo deixa o agendamento original
 * intacto (nada é cancelado). Mantém contato/serviço/profissional/
 * duração/origem do original; o histórico registra RESCHEDULED no antigo
 * e CREATED no novo. Proteções de corrida idênticas ao bookAppointment.
 */
export async function rescheduleAppointment(
  tenantId: string,
  appointmentId: string,
  newDate: string,
  newTime: string,
  actor: AppointmentActor = {},
  now?: Date,
): Promise<RescheduleAppointmentResult> {
  const settings = await readAgendaSettings(tenantId);
  const today = getBrazilDateParts(now);
  if (newDate < today.date) return { ok: false, error: 'essa data já passou' };
  if (settings.maxDaysAhead > 0 && newDate > addDaysToDate(today.date, settings.maxDaysAhead)) {
    return { ok: false, error: 'essa data está além do limite de agendamento da empresa' };
  }
  const startMinutes = timeLabelToMinutes(newTime);
  if (newDate === today.date && startMinutes <= today.minutes + settings.minLeadMinutes) {
    return {
      ok: false,
      error:
        settings.minLeadMinutes > 0
          ? 'esse horário não respeita a antecedência mínima para agendar'
          : 'esse horário já passou hoje',
    };
  }

  const outcome = await withSerializableRetry(async (tx) => {
    const existing = await tx.appointment.findFirst({
      where: { id: appointmentId, tenantId },
      select: {
        id: true,
        status: true,
        startMinutes: true,
        contactId: true,
        conversationId: true,
        serviceId: true,
        professionalId: true,
        notes: true,
        clientPhone: true,
        durationMinutes: true,
        origin: true,
        internalNotes: true,
        clientToken: true,
        professional: { select: { name: true, gapMinutes: true } },
      },
    });
    // Não encontrado OU já cancelado → o chamador recebe erro (nada muda).
    if (!existing || existing.status === 'CANCELLED') return null;

    const durationMinutes = existing.durationMinutes ?? settings.defaultDurationMinutes;
    const gapMinutes = existing.professional?.gapMinutes ?? settings.defaultGapMinutes;

    const recheck = await validateBookingSlot(tx, tenantId, {
      date: newDate,
      startMinutes,
      durationMinutes,
      gapMinutes,
      ...(existing.professionalId ? { professionalId: existing.professionalId } : {}),
    });
    if (recheck) throw new SlotTakenError();

    // O antigo vira CANCELLED PRIMEIRO (com o clientToken ANULADO — o
    // índice único não colide quando o novo nasce com o MESMO token) e
    // ganha o histórico RESCHEDULED apontando o novo horário. Tudo na
    // MESMA transação: falha no create desfaz este update também.
    await tx.appointment.update({
      where: { id: existing.id },
      data: {
        status: 'CANCELLED',
        canceledAt: new Date(),
        // O link "meu agendamento" passa para o NOVO registro.
        clientToken: null,
        ...(actor.actorUserId ? { canceledById: actor.actorUserId } : {}),
        history: {
          create: {
            tenantId,
            kind: 'RESCHEDULED',
            fromValue: `${existing.startMinutes}`,
            toValue: `${newDate} ${newTime}`,
            actorSource: actor.actorSource ?? (existing.origin === 'AI' ? 'IA' : 'Painel'),
            ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
          },
        },
      },
    });

    // O NOVO nasce depois (o token já foi liberado pelo update acima):
    // preserva status/origem/contato/serviço/profissional/duração e o
    // MESMO clientToken — o link "meu agendamento" continua valendo.
    const created = await tx.appointment.create({
      data: {
        tenantId,
        date: newDate,
        startMinutes,
        durationMinutes,
        status: existing.status,
        origin: existing.origin,
        ...(existing.clientToken ? { clientToken: existing.clientToken } : {}),
        ...(existing.contactId ? { contactId: existing.contactId } : {}),
        ...(existing.conversationId ? { conversationId: existing.conversationId } : {}),
        ...(existing.serviceId ? { serviceId: existing.serviceId } : {}),
        ...(existing.professionalId ? { professionalId: existing.professionalId } : {}),
        ...(existing.notes ? { notes: existing.notes } : {}),
        ...(existing.clientPhone ? { clientPhone: existing.clientPhone } : {}),
        ...(existing.internalNotes ? { internalNotes: existing.internalNotes } : {}),
        ...(actor.actorUserId ? { createdById: actor.actorUserId } : {}),
        history: {
          create: {
            tenantId,
            kind: 'CREATED',
            toValue: `${newDate} ${newTime}`,
            actorSource: actor.actorSource ?? (existing.origin === 'AI' ? 'IA' : 'Painel'),
            ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
          },
        },
      },
      select: { id: true },
    });

    return {
      id: created.id,
      date: newDate,
      time: newTime,
      professionalName: existing.professional?.name ?? null,
    };
  }).catch((error: unknown) => {
    if (error instanceof SlotTakenError) {
      return { taken: true as const };
    }
    if (isUniqueViolation(error)) {
      return { taken: true as const };
    }
    throw error;
  });

  if (outcome === null) return { ok: false, error: 'agendamento não encontrado' };
  if ('taken' in outcome) return { ok: false, error: 'esse horário acabou de ser ocupado' };
  const result = outcome;

  try {
    await prisma.notification.deleteMany({ where: { appointmentId, tenantId } });
  } catch (error) {
    console.warn('[agenda] falha ao apagar notificação da remarcação:', error);
  }
  await createAppointmentNotificationAndAudit(tenantId, {
    appointmentId: result.id,
    date: result.date,
    time: result.time,
    professionalName: result.professionalName,
  });
  try {
    await prisma.auditLog.create({
      data: {
        action: 'appointment.reschedule',
        tenantId,
        metadata: { appointmentId, newAppointmentId: result.id },
      },
    });
  } catch (error) {
    console.warn('[agenda] falha ao auditar remarcação:', error);
  }
  return { ok: true, appointmentId: result.id, date: result.date, time: result.time };
}

export const APPOINTMENT_STATUS_KEYS = [
  'PENDING',
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
] as const;

export type AppointmentStatusKey = (typeof APPOINTMENT_STATUS_KEYS)[number];

export type UpdateAppointmentStatusResult =
  { ok: true; changed: boolean; status: AppointmentStatusKey } | { ok: false; error: string };

/**
 * Transição de status de um agendamento (painel). CANCELLED é terminal:
 * não muda de status (cancelar usa cancelAppointment). A mesma transição
 * é no-op (changed: false). Histórico registra STATUS_CHANGED de→para.
 */
export async function updateAppointmentStatus(
  tenantId: string,
  appointmentId: string,
  status: AppointmentStatusKey,
  actor: AppointmentActor = {},
): Promise<UpdateAppointmentStatusResult> {
  const existing = await prisma.appointment.findFirst({
    where: { id: appointmentId, tenantId },
    select: { id: true, status: true },
  });
  if (!existing) return { ok: false, error: 'agendamento não encontrado' };
  if (existing.status === 'CANCELLED') {
    return { ok: false, error: 'agendamento cancelado não muda de status' };
  }
  if (existing.status === status) return { ok: true, changed: false, status };

  await prisma.appointment.update({
    where: { id: appointmentId },
    data: {
      status,
      history: {
        create: {
          tenantId,
          kind: 'STATUS_CHANGED',
          fromValue: existing.status,
          toValue: status,
          ...(actor.actorSource ? { actorSource: actor.actorSource } : {}),
          ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
        },
      },
    },
  });

  // Confirmação REAL da empresa (PENDING→CONFIRMED): o convite BOOKING da
  // avaliação nasce AQUI — nunca antes. Idempotente (dedupe appt:<id>:booking)
  // e melhor esforço: falha não afeta a transição nem duplica o convite.
  if (status === 'CONFIRMED' && existing.status === 'PENDING') {
    try {
      await requestBookingEvaluationForAppointment(tenantId, appointmentId);
    } catch (error) {
      console.warn('[agenda] falha ao solicitar avaliação pós-confirmação:', error);
    }
    // Pré-prontuário do agendamento da IA também nasce na confirmação REAL
    // (a reserva pendente não cria nada — o hook re-lê o agendamento e
    // devolve silenciosamente para origens manuais). Melhor esforço.
    try {
      await ensurePreChartForConfirmedAppointment(tenantId, appointmentId);
    } catch (error) {
      console.warn('[agenda] falha no hook de pré-prontuário:', error);
    }
  }
  try {
    await prisma.auditLog.create({
      data: {
        action: 'appointment.status',
        tenantId,
        metadata: { appointmentId, from: existing.status, to: status },
      },
    });
  } catch (error) {
    console.warn('[agenda] falha ao auditar mudança de status:', error);
  }
  // Painel (e área do profissional) refazem o fetch ao receber o evento.
  await publishConversationEvent({ tenantId, type: 'notification' });
  return { ok: true, changed: true, status };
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
  durationMinutes: number;
  status: string;
  origin: string;
  contactName: string | null;
  contactPhone: string | null;
  serviceName: string | null;
  professionalName: string | null;
  /** Nome do cliente em texto livre quando não há contato vinculado. */
  notes: string | null;
  clientPhone: string | null;
};

/** Próximos agendamentos (a partir de hoje, Brasil, excluindo
 * cancelados) para a página da agenda — contato/serviço/profissional
 * resolvidos por join. */
export async function getUpcomingAppointments(
  tenantId: string,
  limit = 50,
): Promise<UpcomingAppointmentView[]> {
  const today = getBrazilDateParts().date;
  const rows = await prisma.appointment.findMany({
    where: { tenantId, date: { gte: today }, status: { not: 'CANCELLED' } },
    orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
    take: limit,
    include: {
      contact: { select: { name: true, phone: true } },
      service: { select: { name: true } },
      professional: { select: { name: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    durationMinutes: row.durationMinutes,
    status: row.status,
    origin: row.origin,
    contactName: row.contact?.name ?? null,
    contactPhone: row.contact?.phone ?? null,
    serviceName: row.service?.name ?? null,
    professionalName: row.professional?.name ?? null,
    notes: row.notes,
    clientPhone: row.clientPhone,
  }));
}
