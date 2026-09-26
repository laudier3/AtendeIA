/**
 * Núcleo puro dos cálculos do painel (Fase 4) — SEM dependência de
 * `server-only`, Prisma ou banco, para ser testável em unit tests.
 * Tudo que é matemática/agregação vive aqui; o acesso a dados vive
 * em `analytics.ts`.
 */

export const CHART_PERIODS = [7, 30, 90] as const;
export type ChartPeriodDays = (typeof CHART_PERIODS)[number];

/** Período padrão do gráfico de conversas por dia. */
export const DEFAULT_CHART_PERIOD_DAYS: ChartPeriodDays = 30;

/** Janela usada nos indicadores de resposta/tempo médio (dias). */
export const RESPONSE_WINDOW_DAYS = 30;

/** Meta de tempo médio de resposta (segundos) para a barra do indicador. */
export const RESPONSE_TARGET_SECONDS = 5 * 60;

/**
 * Crescimento percentual entre períodos. `null` quando o período anterior
 * não tem base de comparação (ex.: anterior = 0) — a UI mostra "—".
 */
export function growthPercent(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

/** Limita n entre [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Normaliza um valor real para a barra do indicador (0..1). */
export function barRatio(value: number, max: number): number {
  if (max <= 0 || !Number.isFinite(value)) return 0;
  return clamp(value / max, 0, 1);
}

export type DayBucket = { key: string; label: string; count: number };

const DAY_LABEL = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });
const DAY_LABEL_WIDE = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: 'short',
});

/** Começo do dia (meia-noite local) para truncar datas de forma estável. */
export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Distribui eventos em baldes diários contínuos, preenchendo dias sem
 * evento com zero (o gráfico nunca "pula" dias vazios).
 */
export function bucketByDay(
  events: ReadonlyArray<{ createdAt: Date }>,
  days: number,
  now: Date,
): DayBucket[] {
  const today = startOfDay(now);
  const buckets: DayBucket[] = [];
  const counts = new Map<string, number>();

  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    counts.set(day.toISOString(), 0);
    buckets.push({
      key: day.toISOString(),
      label: days > 14 ? DAY_LABEL_WIDE.format(day) : DAY_LABEL.format(day),
      count: 0,
    });
  }

  for (const event of events) {
    const key = startOfDay(event.createdAt).toISOString();
    const current = counts.get(key);
    if (current !== undefined) counts.set(key, current + 1);
  }

  for (const bucket of buckets) {
    bucket.count = counts.get(bucket.key) ?? 0;
  }
  return buckets;
}

/**
 * Formata duração em minutos como "45s", "2min", "1h 20min" (pt-BR).
 * `null`/negativo → "—".
 */
export function formatDurationMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return '—';
  const totalSeconds = Math.round(minutes * 60);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  if (minutes < 60) {
    const seconds = totalSeconds % 60;
    return seconds === 0 ? `${Math.floor(minutes)}min` : `${Math.floor(minutes)}min ${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}min`;
}

/** Formata número com separador de milhar pt-BR. */
export function formatCount(value: number): string {
  return value.toLocaleString('pt-BR');
}

/** Formata percentual com 1 casa (pt-BR); null → "—". */
export function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10) / 10;
  return `${rounded.toLocaleString('pt-BR')}%`;
}

/** Formata avaliação média com 1 casa; null → "—". */
export function formatRating(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${(Math.round(value * 10) / 10).toLocaleString('pt-BR')}`;
}

/** Tempo relativo pt-BR: "agora", "5min", "2h", "3d", "2sem", "12/08". */
export function formatRelativeTime(date: Date, now: Date = new Date()): string {
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 60_000) return 'agora';
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}sem`;
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(date);
}

/** Data/hora completa pt-BR: "01/09/2026, 14:32". */
export function formatDateTime(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Só a hora pt-BR: "14:32" (tooltips dos ticks de entrega). */
export function formatTime(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(date);
}
