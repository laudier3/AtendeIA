// Tipos de enums do schema (Prisma 7) usados na camada de admin. O pacote
// @smartatende/database não re-exporta os enums gerados, então espelhamos os
// valores aqui — a validação de borda (zod + filtros com allowlist) garante
// que só valores válidos cheguem às queries.

export type AffiliateStatus = 'ACTIVE' | 'DISABLED';
export type CommissionStatus = 'PENDING' | 'AVAILABLE' | 'PAID' | 'CANCELED' | 'REVERSED';
export type PayoutStatus = 'REQUESTED' | 'PAID' | 'CANCELED';
export type ReferralStatus = 'ATTRIBUTED' | 'SIGNED_UP' | 'CONVERTED' | 'EXPIRED';
