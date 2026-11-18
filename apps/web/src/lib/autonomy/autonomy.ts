// ─── Autonomia da IA (Fase 5) ─────────────────────────────────────
// Níveis ASSISTED/SEMI/AUTONOMOUS com limites reais: habilitada?
// kill switch? horário permitido (BRT)? teto diário de mensagens
// automáticas? A execução automática NUNCA dispensa os gates dos
// pipelines (janela/template/opt-out/cota) — autonomia é só sobre quem
// APROVA, não sobre o que a Meta permite.
// Worker-safe (sem server-only/next/*).

import { prisma } from '@smartatende/database';

export type AutonomyLevelKey = 'ASSISTED' | 'SEMI' | 'AUTONOMOUS';

export type AllowedHours = { start: number; end: number; weekdays: number[] };

export const AUTONOMY_DEFAULTS: {
  level: AutonomyLevelKey;
  enabled: boolean;
  maxMessagesPerDay: number;
  allowedHours: AllowedHours;
} = {
  level: 'ASSISTED',
  enabled: false,
  maxMessagesPerDay: 10,
  allowedHours: { start: 8, end: 20, weekdays: [1, 2, 3, 4, 5, 6] },
};

export const AUTONOMY_LIMITS = {
  maxMessagesPerDayCap: 200,
  minMaxMessagesPerDay: 0,
} as const;

/** Parse defensivo da janela de horário (JSON do banco/form). */
export function parseAllowedHours(raw: unknown): AllowedHours | null {
  if (raw === null || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const start = Number(value['start']);
  const end = Number(value['end']);
  const weekdays = Array.isArray(value['weekdays']) ? value['weekdays'] : null;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start > 23 ||
    end < 0 ||
    end > 23
  ) {
    return null;
  }
  if (!weekdays || weekdays.length === 0) return null;
  const valid = weekdays.filter(
    (day): day is number => Number.isInteger(day) && day >= 0 && day <= 6,
  );
  if (valid.length === 0) return null;
  return { start, end, weekdays: [...new Set(valid)].sort() };
}

/** Hora/dia da semana de um Date em BRASÍLIA (container = UTC). */
function brtParts(date: Date): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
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
    weekday: WEEKDAYS[parts.find((part) => part.type === 'weekday')?.value ?? ''] ?? 1,
    hour: Number.parseInt(parts.find((part) => part.type === 'hour')?.value ?? '0', 10) || 0,
  };
}

/** true quando o instante cai na janela permitida (BRT). */
export function isWithinAllowedHours(date: Date, allowed: AllowedHours): boolean {
  const brt = brtParts(date);
  if (!allowed.weekdays.includes(brt.weekday)) return false;
  if (allowed.start === allowed.end) return true; // dia inteiro
  if (allowed.start < allowed.end) return brt.hour >= allowed.start && brt.hour < allowed.end;
  // Janela que atravessa a meia-noite (ex.: 20h–8h).
  return brt.hour >= allowed.start || brt.hour < allowed.end;
}

/** Configuração efetiva (defaults quando não há linha no banco). */
export async function getEffectiveAutonomy(tenantId: string): Promise<{
  level: AutonomyLevelKey;
  enabled: boolean;
  maxMessagesPerDay: number;
  allowedHours: AllowedHours;
  killSwitchAt: Date | null;
  killSwitchReason: string | null;
}> {
  const row = await prisma.autonomySettings.findUnique({
    where: { tenantId },
    select: {
      level: true,
      enabled: true,
      maxMessagesPerDay: true,
      allowedHours: true,
      killSwitchAt: true,
      killSwitchReason: true,
    },
  });
  if (!row) {
    return {
      level: AUTONOMY_DEFAULTS.level,
      enabled: AUTONOMY_DEFAULTS.enabled,
      maxMessagesPerDay: AUTONOMY_DEFAULTS.maxMessagesPerDay,
      allowedHours: AUTONOMY_DEFAULTS.allowedHours,
      killSwitchAt: null,
      killSwitchReason: null,
    };
  }
  return {
    level: row.level,
    enabled: row.enabled,
    maxMessagesPerDay: Math.min(
      Math.max(row.maxMessagesPerDay, 0),
      AUTONOMY_LIMITS.maxMessagesPerDayCap,
    ),
    allowedHours: parseAllowedHours(row.allowedHours) ?? AUTONOMY_DEFAULTS.allowedHours,
    killSwitchAt: row.killSwitchAt,
    killSwitchReason: row.killSwitchReason,
  };
}

/** Mensagens comerciais AUTOMÁTICAS enviadas hoje (follow-ups + campanhas). */
export async function countCommercialMessagesToday(
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const [followUps, campaignRecipients] = await Promise.all([
    prisma.followUp.count({
      where: { tenantId, status: 'SENT', sentAt: { gte: start } },
    }),
    prisma.campaignRecipient.count({
      where: {
        status: 'SENT',
        sentAt: { gte: start },
        campaign: { tenantId, aiGeneratedAt: { not: null } },
      },
    }),
  ]);
  return followUps + campaignRecipients;
}

export type AutoExecuteCheck = { ok: true } | { ok: false; reason: string };

/**
 * Pode executar AUTOMATICAMENTE? Requer: autonomia habilitada, sem kill
 * switch, nível ≥ exigido, horário dentro da janela permitida e teto
 * diário não estourado. Falha = motivo honesto para o feed/log.
 */
export async function canAutoExecute(
  tenantId: string,
  input: { level: 'SEMI' | 'AUTONOMOUS'; now?: Date } = { level: 'SEMI' },
): Promise<AutoExecuteCheck> {
  const now = input.now ?? new Date();
  const autonomy = await getEffectiveAutonomy(tenantId);

  if (!autonomy.enabled) return { ok: false, reason: 'autonomia desativada' };
  if (autonomy.killSwitchAt) {
    return {
      ok: false,
      reason: `interrompida pelo usuário (${autonomy.killSwitchReason ?? 'sem motivo'})`,
    };
  }
  const RANK: Record<AutonomyLevelKey, number> = { ASSISTED: 0, SEMI: 1, AUTONOMOUS: 2 };
  if (RANK[autonomy.level] < RANK[input.level]) {
    return { ok: false, reason: `nível ${autonomy.level} abaixo do exigido (${input.level})` };
  }
  if (!isWithinAllowedHours(now, autonomy.allowedHours)) {
    return { ok: false, reason: 'fora do horário permitido' };
  }
  if (autonomy.maxMessagesPerDay === 0) {
    return { ok: false, reason: 'teto diário zerado — execução automática desligada' };
  }
  const sentToday = await countCommercialMessagesToday(tenantId, now);
  if (sentToday >= autonomy.maxMessagesPerDay) {
    return {
      ok: false,
      reason: `teto diário atingido (${sentToday}/${autonomy.maxMessagesPerDay})`,
    };
  }
  return { ok: true };
}

/** Restante do teto diário (0 = nada mais automático hoje). */
export async function remainingAutoBudget(
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  const autonomy = await getEffectiveAutonomy(tenantId);
  const sentToday = await countCommercialMessagesToday(tenantId, now);
  return Math.max(0, autonomy.maxMessagesPerDay - sentToday);
}

/**
 * Próximo instante dentro da janela permitida depois de `after` (BRT),
 * varrendo hora a hora (máx. 8 dias). Nunca fora da janela — a execução
 * automática não agenda mensagem fora do horário autorizado.
 */
export function nextAllowedSlot(after: Date, allowed: AllowedHours): Date {
  const HOUR_MS = 60 * 60 * 1000;
  let candidate = new Date(after.getTime() + 5 * 60 * 1000);
  for (let i = 0; i < 8 * 24; i++) {
    if (isWithinAllowedHours(candidate, allowed)) return candidate;
    candidate = new Date(candidate.getTime() + HOUR_MS);
  }
  // Janela vazia de fato (impossível com parse validado) — fallback +24h.
  return new Date(after.getTime() + 24 * HOUR_MS);
}
