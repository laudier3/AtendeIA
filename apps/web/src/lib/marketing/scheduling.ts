// ─── Programação inteligente de envios (Marketing Autônomo) ────────
// NUNCA presume "melhor horário universal": o histórico REAL de respostas
// do tenant (mensagens INBOUND por dia/hora em horário de Brasília) elege
// a janela de maior engajamento. Sem histórico suficiente, devolve uma
// sugestão NEUTRA e rotulada como tal (honestidade, não presunção).
// Worker-safe (sem server-only/next/*).

import { prisma } from '@smartatende/database';

export type SendTimeProposal = {
  proposedFor: Date;
  /** Dia da semana 0–6 (BRT) e hora da janela de maior engajamento. */
  weekday: number;
  hour: number;
  /** Evidência honesta da escolha (mostrada na UI). */
  evidence: string;
};

export const MIN_DELAY_MS = 5 * 60 * 1000;
export const MAX_DELAY_MS = 30 * 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Dia/hora/minuto de um Date em horário de BRASÍLIA (container = UTC). */
function brtParts(date: Date): { weekday: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const weekdayPart = parts.find((part) => part.type === 'weekday')?.value ?? '';
  const hourPart = parts.find((part) => part.type === 'hour')?.value ?? '';
  const minutePart = parts.find((part) => part.type === 'minute')?.value ?? '0';
  const WEEKDAYS: Record<string, number> = {
    'dom.': 0,
    'seg.': 1,
    'ter.': 2,
    'qua.': 3,
    'qui.': 4,
    'sex.': 5,
    'sáb.': 6,
  };
  return {
    weekday: WEEKDAYS[weekdayPart] ?? 1,
    hour: Number.parseInt(hourPart, 10) || 0,
    minute: Number.parseInt(minutePart, 10) || 0,
  };
}

/**
 * Histograma de engajamento do tenant: respostas INBOUND dos últimos 90
 * dias por (dia da semana, hora) em BRT. Vazio = sem histórico.
 */
export async function buildEngagementHistogram(
  tenantId: string,
  input: { now?: Date; days?: number } = {},
): Promise<Map<string, number>> {
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - (input.days ?? 90) * DAY_MS);
  const messages = await prisma.message.findMany({
    where: {
      direction: 'INBOUND',
      deletedAt: null,
      createdAt: { gte: since },
      conversation: { tenantId, deletedAt: null },
    },
    select: { createdAt: true },
    take: 5000,
  });

  const histogram = new Map<string, number>();
  for (const message of messages) {
    const { weekday, hour } = brtParts(message.createdAt);
    const key = `${weekday}:${hour}`;
    histogram.set(key, (histogram.get(key) ?? 0) + 1);
  }
  return histogram;
}

/**
 * Próxima ocorrência de (weekday, hour) em BRT, minuto 0, DEPOIS de
 * `after`. Aritmética de relógio BRT: America/Sao_Paulo é UTC-3 fixo
 * (sem DST desde 2019) — a conversão Intl equivale a +3h para UTC.
 * Se a hora-alvo de hoje já passou, vai para o mesmo dia da próxima
 * semana. Determinístico e testável.
 */
export function nextOccurrence(weekday: number, hour: number, after: Date): Date {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(after);
  const WEEKDAYS: Record<string, number> = {
    'dom.': 0,
    'seg.': 1,
    'ter.': 2,
    'qua.': 3,
    'qui.': 4,
    'sex.': 5,
    'sáb.': 6,
  };
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  const year = Number(get('year'));
  const month = Number(get('month')) - 1;
  const day = Number(get('day'));
  const brtWeekday = WEEKDAYS[get('weekday')] ?? 1;
  const brtHour = Number(get('hour')) || 0;
  const brtMinute = Number(get('minute')) || 0;

  let daysAhead = (weekday - brtWeekday + 7) % 7;
  if (daysAhead === 0 && (brtHour > hour || (brtHour === hour && brtMinute > 0))) {
    // Hora-alvo de hoje já passou → mesma hora na próxima semana.
    daysAhead = 7;
  }

  // Relógio BRT → UTC: +3h (BRT fixo). Date.UTC cuida de viradas de mês/ano.
  return new Date(Date.UTC(year, month, day + daysAhead, hour + 3, 0, 0, 0));
}

/**
 * Propõe a data/hora do próximo envio: maior janela de engajamento real
 * dentro de [now+5min, now+30d]. Sem histórico → sugestão neutra
 * (próximo dia útil, 10h BRT) com evidência honesta de que é default.
 */
export async function proposeSendTime(
  tenantId: string,
  input: { now?: Date; offsetDays?: number } = {},
): Promise<SendTimeProposal> {
  const now = input.now ?? new Date();
  const histogram = await buildEngagementHistogram(tenantId, { now });

  let best: { weekday: number; hour: number; count: number } | null = null;
  for (const [key, count] of histogram) {
    const [weekdayRaw, hourRaw] = key.split(':');
    const weekday = Number(weekdayRaw);
    const hour = Number(hourRaw);
    if (!best || count > best.count) best = { weekday, hour, count };
  }

  if (best && best.count >= 2) {
    const base = new Date(now.getTime() + (input.offsetDays ?? 0) * DAY_MS);
    let proposedFor = nextOccurrence(best.weekday, best.hour, base);
    if (proposedFor.getTime() - now.getTime() < MIN_DELAY_MS) {
      proposedFor = nextOccurrence(best.weekday, best.hour, new Date(now.getTime() + MIN_DELAY_MS));
    }
    if (proposedFor.getTime() - now.getTime() > MAX_DELAY_MS) {
      proposedFor = new Date(
        now.getTime() + Math.min((input.offsetDays ?? 2) * DAY_MS, MAX_DELAY_MS),
      );
    }
    const dayNames = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
    return {
      proposedFor,
      weekday: best.weekday,
      hour: best.hour,
      evidence: `${best.count} resposta(s) de clientes em ${dayNames[best.weekday] ?? ''} por volta das ${best.hour}h (últimos 90 dias, horário de Brasília).`,
    };
  }

  // Sem histórico suficiente: default NEUTRO, nunca "melhor horário".
  const proposedFor = nextOccurrence(1, 10, new Date(now.getTime() + MIN_DELAY_MS));
  return {
    proposedFor,
    weekday: 1,
    hour: 10,
    evidence:
      'Sem histórico de engajamento suficiente — sugestão neutra (segunda-feira, 10h, Brasília), não uma otimização.',
  };
}
