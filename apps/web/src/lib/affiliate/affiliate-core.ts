import 'server-only';

import { randomBytes } from 'node:crypto';
import { prisma } from '@smartatende/database';

import { decryptSecret, encryptSecret } from '@/lib/whatsapp/crypto';
import { maskPixKey, normalizePixKey, validatePixKey, type PixKeyType } from './pix';
import { parseReferralCookie, visitorHashOf } from './referral-cookie';
import { getAffiliateSettings } from './settings';

/**
 * Núcleo do programa de afiliados — SERVER-ONLY. Todas as regras de
 * atribuição e comissão vivem aqui e NUNCA confiam em dado do frontend:
 *  - o afiliado vem do cookie ASSINADO lido no cadastro (nunca de campo);
 *  - a comissão nasce do evento de assinatura validado (webhook Stripe);
 *  - idempotência estrutural: `referralId @unique` em comissões e
 *    `sourceEventId @unique` cobrem replay/corrida do webhook;
 *  - autoindicação é rejeitada (afiliado nunca indica a própria conta);
 *  - a chave PIX vive só encriptada (AES-256-GCM, AUTH_SECRET).
 */

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

/** Código público do link: 12 chars base64url aleatórios (não sequencial). */
export function generateAffiliateCode(): string {
  return randomBytes(9).toString('base64url');
}

export type AffiliatePublic = {
  id: string;
  code: string;
  status: 'ACTIVE' | 'DISABLED';
  pixKeyType: PixKeyType | null;
  pixKeyMasked: string | null;
};

export async function getAffiliateByUserId(userId: string): Promise<AffiliatePublic | null> {
  const row = await prisma.affiliate.findUnique({ where: { userId } });
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    status: row.status,
    pixKeyType: row.pixKeyType,
    pixKeyMasked: row.pixKeyMasked,
  };
}

/** Torna o usuário um afiliado (idempotente: devolve o existente). */
export async function createAffiliate(userId: string): Promise<AffiliatePublic> {
  const existing = await prisma.affiliate.findUnique({ where: { userId } });
  if (existing) {
    return {
      id: existing.id,
      code: existing.code,
      status: existing.status,
      pixKeyType: existing.pixKeyType,
      pixKeyMasked: existing.pixKeyMasked,
    };
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const row = await prisma.affiliate.create({
        data: { userId, code: generateAffiliateCode() },
      });
      await prisma.auditLog.create({
        data: { action: 'affiliate.created', userId, metadata: { affiliateId: row.id } },
      });
      return {
        id: row.id,
        code: row.code,
        status: row.status,
        pixKeyType: null,
        pixKeyMasked: null,
      };
    } catch (error) {
      // Colisão rara de código: tenta de novo; qualquer outra falha sobe.
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new Error('Não foi possível gerar o código do afiliado. Tente novamente.');
}

/**
 * Registra o clique no link (?ref=code) e mantém a linha de indicação do
 * visitante (último clique vence enquanto não reivindicada). Retorna false
 * quando o programa está desligado, o código é inválido ou o afiliado
 * está desativado — o cookie NÃO é plantado.
 */
export async function recordReferralClick(code: string, visitorId: string): Promise<boolean> {
  const settings = await getAffiliateSettings();
  if (!settings.programEnabled) return false;

  const affiliate = await prisma.affiliate.findUnique({
    where: { code },
    select: { id: true, status: true },
  });
  if (!affiliate || affiliate.status !== 'ACTIVE') return false;

  const visitorHash = visitorHashOf(visitorId);
  await prisma.$transaction(async (tx) => {
    await tx.affiliateClick.create({ data: { affiliateId: affiliate.id, visitorHash } });
    // Reivindicada/convertida é imutável — EXPIRED pode ser REATRIBUÍDA:
    // um novo clique dentro de nova janela renova attributedAt e reabre a
    // indicação (o cookie expirado não condena o visitante para sempre).
    const claimed = await tx.referral.findFirst({
      where: { visitorHash, status: { in: ['SIGNED_UP', 'CONVERTED'] } },
      select: { id: true },
    });
    if (claimed) return;
    await tx.referral.upsert({
      where: { visitorHash },
      create: { affiliateId: affiliate.id, visitorHash },
      update: {
        affiliateId: affiliate.id,
        attributedAt: new Date(),
        status: 'ATTRIBUTED',
      },
    });
  });
  return true;
}

export type AttributionResult = 'attributed' | 'none';

/**
 * Reivindica a indicação no cadastro (usuário + tenant recém-criados).
 * Lê o cookie assinado — o afiliado NUNCA vem do formulário. Janela de
 * atribuição das settings; vencida → EXPIRED. Autoindicação, programa
 * desligado, afiliado desativado, cookie adulterado ou indicação já
 * reivindicada → 'none' (silencioso: cadastro segue normalmente).
 */
export async function attributeReferralOnSignup(args: {
  userId: string;
  tenantId: string;
  cookieValue: string | null;
  authSecret: string;
}): Promise<AttributionResult> {
  if (!args.cookieValue) return 'none';
  const payload = parseReferralCookie(args.cookieValue, args.authSecret);
  if (!payload) return 'none';

  const settings = await getAffiliateSettings();
  if (!settings.programEnabled) return 'none';

  const affiliate = await prisma.affiliate.findUnique({
    where: { code: payload.code },
    select: { id: true, userId: true, status: true },
  });
  if (!affiliate || affiliate.status !== 'ACTIVE') return 'none';

  // Anti-autoindicação: o afiliado não pode indicar a própria conta.
  if (affiliate.userId === args.userId) return 'none';

  const visitorHash = visitorHashOf(payload.visitorId);
  const referral = await prisma.referral.findUnique({
    where: { visitorHash },
    select: { id: true, affiliateId: true, status: true, attributedAt: true },
  });
  if (!referral || referral.affiliateId !== affiliate.id) return 'none';

  if (
    referral.attributedAt.getTime() + settings.attributionWindowDays * 24 * 60 * 60 * 1000 <
    Date.now()
  ) {
    await prisma.referral.updateMany({
      where: { id: referral.id, status: 'ATTRIBUTED' },
      data: { status: 'EXPIRED' },
    });
    return 'none';
  }

  const claimed = await prisma.referral.updateMany({
    where: { id: referral.id, status: 'ATTRIBUTED', referredUserId: null },
    data: {
      referredUserId: args.userId,
      tenantId: args.tenantId,
      status: 'SIGNED_UP',
      signedUpAt: new Date(),
    },
  });
  if (claimed.count === 0) return 'none'; // corrida: outra requisição reivindicou

  await prisma.auditLog.create({
    data: {
      action: 'affiliate.referral_signed_up',
      userId: args.userId,
      tenantId: args.tenantId,
      metadata: { referralId: referral.id, affiliateId: affiliate.id },
    },
  });
  return 'attributed';
}

export type CommissionOutcome =
  | { kind: 'created'; status: 'PENDING' | 'AVAILABLE' }
  | { kind: 'confirmed'; status: 'AVAILABLE' }
  | { kind: 'existing' }
  | { kind: 'none' };

/**
 * Cria a comissão para uma assinatura recém-ativada do tenant indicado.
 * Chamado SÓ pelo webhook da Stripe (evento validado e idempotente).
 * Regra central (spec): comissão nasce PENDING quando a assinatura foi
 * criada/ativada e AVAILABLE quando o evento já confirma o pagamento
 * (invoice.paid); replay de evento NUNCA duplica (referralId/sourceEventId
 * únicos) e um pagamento confirmado em replay promove PENDING → AVAILABLE.
 */
export async function createCommissionForSubscription(input: {
  subscriptionId: string;
  tenantId: string;
  planCode: string;
  sourceEventId: string;
  paymentConfirmed: boolean;
}): Promise<CommissionOutcome> {
  const settings = await getAffiliateSettings();
  if (!settings.programEnabled) return { kind: 'none' };
  if (!settings.eligiblePlanCodes.includes(input.planCode)) return { kind: 'none' };

  const subscription = await prisma.subscription.findUnique({
    where: { id: input.subscriptionId },
    select: { id: true, tenantId: true },
  });
  if (!subscription || subscription.tenantId !== input.tenantId) return { kind: 'none' };

  // SIGNED_UP (primeiro evento) OU CONVERTED (eventos seguintes — o
  // invoice.paid precisa reencontrar a indicação para confirmar a comissão
  // PENDING criada no checkout).
  const referral = await prisma.referral.findFirst({
    where: { tenantId: input.tenantId, status: { in: ['SIGNED_UP', 'CONVERTED'] } },
    orderBy: { signedUpAt: 'asc' },
    select: { id: true, affiliateId: true, referredUserId: true },
  });
  if (!referral) return { kind: 'none' };

  // A indicação só converte para o DONO do tenant (quem cadastrou a conta):
  // defesa extra contra uma linha SIGNED_UP estranha gerar comissão.
  const owner = await prisma.userTenant.findFirst({
    where: { tenantId: input.tenantId, role: 'OWNER' },
    select: { userId: true },
  });
  if (!owner || referral.referredUserId !== owner.userId) return { kind: 'none' };

  const affiliate = await prisma.affiliate.findUnique({
    where: { id: referral.affiliateId },
    select: { userId: true, status: true },
  });
  if (!affiliate || affiliate.status !== 'ACTIVE') return { kind: 'none' };
  if (affiliate.userId === referral.referredUserId) return { kind: 'none' }; // autoindicação

  const existing = await prisma.affiliateCommission.findUnique({
    where: { referralId: referral.id },
  });
  if (existing) {
    if (input.paymentConfirmed && existing.status === 'PENDING') {
      await prisma.affiliateCommission.updateMany({
        where: { id: existing.id, status: 'PENDING' },
        data: { status: 'AVAILABLE', approvedAt: new Date() },
      });
      return { kind: 'confirmed', status: 'AVAILABLE' };
    }
    return { kind: 'existing' };
  }

  const amountCents = settings.commissionAmountCents;
  const status = input.paymentConfirmed ? 'AVAILABLE' : 'PENDING';
  try {
    await prisma.affiliateCommission.create({
      data: {
        affiliateId: referral.affiliateId,
        referralId: referral.id,
        subscriptionId: subscription.id,
        sourceEventId: input.sourceEventId,
        amountCents,
        status,
        approvedAt: input.paymentConfirmed ? new Date() : null,
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      // Replay concorrente: outra requisição criou primeiro — idempotente.
      const race = await prisma.affiliateCommission.findUnique({
        where: { referralId: referral.id },
      });
      if (race && input.paymentConfirmed && race.status === 'PENDING') {
        await prisma.affiliateCommission.updateMany({
          where: { id: race.id, status: 'PENDING' },
          data: { status: 'AVAILABLE', approvedAt: new Date() },
        });
        return { kind: 'confirmed', status: 'AVAILABLE' };
      }
      return { kind: 'existing' };
    }
    throw error;
  }

  await prisma.referral.updateMany({
    where: { id: referral.id, status: 'SIGNED_UP' },
    data: { status: 'CONVERTED', convertedAt: new Date() },
  });
  await prisma.auditLog.create({
    data: {
      action: 'affiliate.commission_created',
      tenantId: input.tenantId,
      metadata: {
        referralId: referral.id,
        affiliateId: referral.affiliateId,
        amountCents,
        sourceEventId: input.sourceEventId,
      },
    },
  });
  return { kind: 'created', status };
}

/**
 * Regra central de cancelamento/estorno (spec §32): assinatura cancelada
 * ou pagamento revertido REVERTE comissões ainda não pagas ao afiliado
 * (PENDING/AVAILABLE) e libera a reserva de saque. Comissões já PAGAS
 * permanecem — nunca se apaga comissão; cobrança retroativa é contábil.
 */
export async function reverseCommissionsForSubscription(subscriptionId: string): Promise<number> {
  const result = await prisma.$transaction(async (tx) => {
    // Saques em análise que reservaram estas comissões: o valor precisa ser
    // recalculado (nunca pagar valor já revertido). Com reserva zerada, o
    // saque é cancelado automaticamente — o admin nunca paga um total que
    // não corresponde às comissões ainda vinculadas.
    const affected = await tx.affiliateCommission.findMany({
      where: { subscriptionId, status: { in: ['PENDING', 'AVAILABLE'] } },
      select: { payoutId: true },
    });
    const payoutIds = [
      ...new Set(affected.map((row) => row.payoutId).filter((id): id is string => id !== null)),
    ];

    const reversed = await tx.affiliateCommission.updateMany({
      where: { subscriptionId, status: { in: ['PENDING', 'AVAILABLE'] } },
      data: { status: 'REVERSED', reversedAt: new Date(), payoutId: null },
    });

    for (const payoutId of payoutIds) {
      const remaining = await tx.affiliateCommission.aggregate({
        where: { payoutId },
        _sum: { amountCents: true },
      });
      const remainingCents = remaining._sum.amountCents ?? 0;
      if (remainingCents === 0) {
        await tx.affiliatePayout.update({
          where: { id: payoutId },
          data: {
            status: 'CANCELED',
            processedAt: new Date(),
            notes: 'Comissões revertidas após cancelamento/estorno do cliente.',
          },
        });
        await tx.auditLog.create({
          data: {
            action: 'affiliate.payout_canceled',
            metadata: { payoutId, reason: 'commission_reversal' },
          },
        });
      } else {
        await tx.affiliatePayout.update({
          where: { id: payoutId },
          data: { amountCents: remainingCents },
        });
      }
    }
    return reversed;
  });

  if (result.count > 0) {
    await prisma.auditLog.create({
      data: {
        action: 'affiliate.commission_reversed',
        metadata: { subscriptionId, count: result.count },
      },
    });
  }
  return result.count;
}

// ─── Chave PIX ────────────────────────────────────────────────────────────

export class PixKeyError extends Error {}

export async function updateAffiliatePixKey(input: {
  userId: string;
  affiliateId: string;
  type: PixKeyType;
  value: string;
  authSecret: string;
}): Promise<{ pixKeyMasked: string; pixKeyType: PixKeyType }> {
  const normalized = normalizePixKey(input.type, input.value);
  const error = validatePixKey(input.type, normalized);
  if (error) throw new PixKeyError(error);
  if (normalized.length > 140) throw new PixKeyError('Chave PIX muito longa.');

  const masked = maskPixKey(input.type, normalized);
  const encrypted = encryptSecret(normalized, input.authSecret);

  await prisma.$transaction(async (tx) => {
    // Ownership: o afiliado só altera a PRÓPRIA chave (userId da sessão).
    const affiliate = await tx.affiliate.findFirst({
      where: { id: input.affiliateId, userId: input.userId },
      select: { id: true },
    });
    if (!affiliate) throw new PixKeyError('Afiliado não encontrado.');

    await tx.affiliate.update({
      where: { id: affiliate.id },
      data: {
        pixKeyEncrypted: encrypted,
        pixKeyType: input.type,
        pixKeyMasked: masked,
        pixKeyChangedAt: new Date(),
      },
    });
    await tx.affiliatePixKeyHistory.create({
      data: { affiliateId: affiliate.id, pixKeyType: input.type, pixKeyMasked: masked },
    });
    await tx.auditLog.create({
      data: {
        action: 'affiliate.pix_key_changed',
        userId: input.userId,
        // Sem tenant (afiliação é global) e SEM a chave no metadata.
        metadata: { type: input.type },
      },
    });
  });

  return { pixKeyMasked: masked, pixKeyType: input.type };
}

/**
 * Revela a chave completa para o ADMIN (necessária para pagar o PIX
 * externamente). Ação auditada; listas nunca expõem a chave.
 */
export async function revealAffiliatePixKey(
  affiliateId: string,
  adminUserId: string,
  authSecret: string,
): Promise<string | null> {
  const affiliate = await prisma.affiliate.findUnique({
    where: { id: affiliateId },
    select: { pixKeyEncrypted: true },
  });
  if (!affiliate?.pixKeyEncrypted) return null;
  const key = decryptSecret(affiliate.pixKeyEncrypted, authSecret);
  if (key !== null) {
    await prisma.auditLog.create({
      data: {
        action: 'admin.pix_key_revealed',
        userId: adminUserId,
        metadata: { affiliateId },
      },
    });
  }
  return key;
}

// ─── Painel do afiliado (somente dados do PRÓPRIO afiliado) ──────────────

export async function getAffiliateDashboardData(affiliateId: string) {
  const [clicks, referrals, converted, commissions, balanceAvailable, payoutsPaid] =
    await Promise.all([
      prisma.affiliateClick.count({ where: { affiliateId } }),
      prisma.referral.count({ where: { affiliateId } }),
      prisma.referral.count({ where: { affiliateId, status: 'CONVERTED' } }),
      prisma.affiliateCommission.groupBy({
        by: ['status'],
        where: { affiliateId },
        _sum: { amountCents: true },
      }),
      prisma.affiliateCommission.aggregate({
        where: { affiliateId, status: 'AVAILABLE', payoutId: null },
        _sum: { amountCents: true },
      }),
      prisma.affiliatePayout.aggregate({
        where: { affiliateId, status: 'PAID' },
        _sum: { amountCents: true },
      }),
    ]);

  const sumOf = (status: string): number =>
    commissions.find((row) => row.status === status)?._sum.amountCents ?? 0;

  return {
    clicks,
    referrals,
    converted,
    availableCents: balanceAvailable._sum.amountCents ?? 0,
    pendingCents: sumOf('PENDING'),
    paidCents: payoutsPaid._sum.amountCents ?? 0,
    canceledCents: sumOf('CANCELED'),
    reversedCents: sumOf('REVERSED'),
    totalCents: commissions.reduce((acc, row) => acc + (row._sum.amountCents ?? 0), 0),
  };
}

export async function listAffiliateReferrals(
  affiliateId: string,
  args: {
    page: number;
    pageSize: number;
    status?: 'SIGNED_UP' | 'CONVERTED' | 'EXPIRED' | undefined;
  },
) {
  const where = {
    affiliateId,
    ...(args.status ? { status: args.status } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.referral.count({ where }),
    prisma.referral.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (args.page - 1) * args.pageSize,
      take: args.pageSize,
      select: {
        id: true,
        status: true,
        signedUpAt: true,
        convertedAt: true,
        createdAt: true,
        referredUser: { select: { name: true } },
        commissions: { select: { status: true, amountCents: true } },
      },
    }),
  ]);
  return { total, page: args.page, pageSize: args.pageSize, rows };
}

export async function listAffiliateCommissions(
  affiliateId: string,
  args: { page: number; pageSize: number; status?: string | undefined },
) {
  const where = {
    affiliateId,
    ...(args.status ? { status: args.status as never } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.affiliateCommission.count({ where }),
    prisma.affiliateCommission.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (args.page - 1) * args.pageSize,
      take: args.pageSize,
      select: {
        id: true,
        status: true,
        amountCents: true,
        approvedAt: true,
        paidAt: true,
        reversedAt: true,
        createdAt: true,
        referral: { select: { referredUser: { select: { name: true } } } },
      },
    }),
  ]);
  return { total, page: args.page, pageSize: args.pageSize, rows };
}

export async function listAffiliatePayouts(
  affiliateId: string,
  args: { page: number; pageSize: number; status?: string | undefined },
) {
  const where = {
    affiliateId,
    ...(args.status ? { status: args.status as never } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.affiliatePayout.count({ where }),
    prisma.affiliatePayout.findMany({
      where,
      orderBy: { requestedAt: 'desc' },
      skip: (args.page - 1) * args.pageSize,
      take: args.pageSize,
      select: {
        id: true,
        amountCents: true,
        status: true,
        pixKeyType: true,
        pixKeyMasked: true,
        requestedAt: true,
        processedAt: true,
        externalReference: true,
        notes: true,
      },
    }),
  ]);
  return { total, page: args.page, pageSize: args.pageSize, rows };
}
