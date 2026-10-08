import 'server-only';

import { prisma } from '@smartatende/database';

/**
 * Configurações do programa de afiliados (singleton `AffiliateSettings`
 * id 1, criado pelo seed). Regras de negócio NUNCA hardcoded nas APIs —
 * comissão, janela de atribuição, saque mínimo e planos elegíveis leem
 * daqui; os defaults da spec valem quando a linha ainda não existe.
 */

export const AFFILIATE_DEFAULTS = {
  programEnabled: true,
  /** R$ 20,00 por conversão elegível (alterado de R$ 50,00 em 08/out/2026). */
  commissionAmountCents: 2000,
  attributionWindowDays: 30,
  minimumPayoutCents: 5000,
  eligiblePlanCodes: ['STARTER', 'PRO', 'BUSINESS'],
} as const;

export type AffiliateSettingsValues = {
  programEnabled: boolean;
  commissionAmountCents: number;
  attributionWindowDays: number;
  minimumPayoutCents: number;
  eligiblePlanCodes: string[];
};

export async function getAffiliateSettings(): Promise<AffiliateSettingsValues> {
  const row = await prisma.affiliateSettings.findUnique({ where: { id: 1 } });
  if (!row) {
    return {
      ...AFFILIATE_DEFAULTS,
      eligiblePlanCodes: [...AFFILIATE_DEFAULTS.eligiblePlanCodes],
    };
  }
  return {
    programEnabled: row.programEnabled,
    commissionAmountCents: row.commissionAmountCents,
    attributionWindowDays: row.attributionWindowDays,
    minimumPayoutCents: row.minimumPayoutCents,
    eligiblePlanCodes: [...row.eligiblePlanCodes],
  };
}

/** Garante a linha singleton (chamado pelo seed e por writes administrativos). */
export async function ensureAffiliateSettings(): Promise<void> {
  await prisma.affiliateSettings.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
}
