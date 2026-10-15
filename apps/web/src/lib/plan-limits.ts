// ─── Limites de plano — fonte única de verdade (Feature 4) ──────────
// TODO gate de recurso lê o JSON `Plan.limits` por AQUI: chave tipada,
// fallback central e nunca um cast espalhado pelo código. Os valores do
// seed (packages/database/prisma/seed.ts) continuam mandando — o fallback
// só cobre planos antigos/novos sem a chave. Puro e worker-safe (sem
// server-only, como subscription-core).

export const PLAN_LIMIT_KEYS = [
  'users',
  'whatsappNumbers',
  'professionals',
  'messagesPerMonth',
  'campaignsPerMonth',
] as const;

export type PlanLimitKey = (typeof PLAN_LIMIT_KEYS)[number];

/** Fallback por chave para plano sem o campo (novo/antigo). */
export const PLAN_LIMIT_DEFAULTS: Record<PlanLimitKey, number> = {
  users: 1,
  whatsappNumbers: 1,
  professionals: 1,
  messagesPerMonth: 1000,
  campaignsPerMonth: 1,
};

/** JSON `Plan.limits` do Prisma (JsonValue) ou qualquer desconhecido. */
export type PlanLimitsInput = unknown;

/**
 * Lê um limite do plano com fallback central. Valores não numéricos,
 * negativos ou não finitos caem no default — um plano mal seedado nunca
 * vira NaN no gate.
 */
export function readPlanLimit(limits: PlanLimitsInput, key: PlanLimitKey): number {
  const record =
    typeof limits === 'object' && limits !== null ? (limits as Record<string, unknown>) : null;
  const raw = record?.[key];
  const parsed =
    typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
  return parsed ?? PLAN_LIMIT_DEFAULTS[key];
}

/**
 * Todos os limites de um plano como objeto pronto para UI/gates.
 */
export function readPlanLimits(limits: PlanLimitsInput): Record<PlanLimitKey, number> {
  return Object.fromEntries(
    PLAN_LIMIT_KEYS.map((key) => [key, readPlanLimit(limits, key)]),
  ) as Record<PlanLimitKey, number>;
}
