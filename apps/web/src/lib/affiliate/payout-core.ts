import 'server-only';

import { prisma } from '@smartatende/database';

import { getAffiliateSettings } from './settings';

/**
 * Saques do programa de afiliados — SERVER-ONLY. Toda operação financeira
 * é transacional e o valor é SEMPRE calculado no backend (spec §25/§29):
 *  1. trava a linha do afiliado (`SELECT ... FOR UPDATE`) — dois saques
 *     simultâneos com saldo para um só NUNCA passam juntos (spec §30);
 *  2. saldo = soma das comissões AVAILABLE sem payoutId (o próprio banco
 *     é a fonte da verdade — nunca um valor vindo do frontend);
 *  3. no saque, as comissões recebem payoutId (reserva) e saem do saldo;
 *  4. NÃO há integração PIX automática: o admin paga externamente e marca
 *     PAID registrando comprovante/referência/notas (auditado).
 */

export type PayoutErrorCode =
  | 'PROGRAM_DISABLED'
  | 'NO_PIX_KEY'
  | 'BALANCE_BELOW_MINIMUM'
  | 'PENDING_PAYOUT_EXISTS'
  | 'NOT_FOUND'
  | 'INVALID_STATE';

export class PayoutError extends Error {
  readonly code: PayoutErrorCode;
  readonly balanceCents: number | null;
  readonly minimumPayoutCents: number | null;

  constructor(
    code: PayoutErrorCode,
    message: string,
    extra: { balanceCents?: number; minimumPayoutCents?: number } = {},
  ) {
    super(message);
    this.name = 'PayoutError';
    this.code = code;
    this.balanceCents = extra.balanceCents ?? null;
    this.minimumPayoutCents = extra.minimumPayoutCents ?? null;
  }
}

/** Saldo disponível para saque (comissões AVAILABLE não reservadas). */
export async function getAffiliateBalance(affiliateId: string): Promise<number> {
  const result = await prisma.affiliateCommission.aggregate({
    where: { affiliateId, status: 'AVAILABLE', payoutId: null },
    _sum: { amountCents: true },
  });
  return result._sum.amountCents ?? 0;
}

/**
 * Solicita saque do saldo total disponível. Não recebe valor do cliente —
 * o montante é a soma das comissões elegíveis no momento da transação.
 */
export async function requestPayout(input: {
  affiliateId: string;
  userId: string;
}): Promise<{ payoutId: string; amountCents: number }> {
  const settings = await getAffiliateSettings();
  if (!settings.programEnabled) {
    throw new PayoutError('PROGRAM_DISABLED', 'O programa de afiliados está desativado.');
  }

  return prisma.$transaction(async (tx) => {
    // Trava a linha do afiliado: corrida de dois saques simultâneos resolve
    // em série — o segundo vê a reserva do primeiro (spec §30).
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Affiliate" WHERE id = ${input.affiliateId} FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new PayoutError('NOT_FOUND', 'Afiliado não encontrado.');
    }

    // Ownership: só o PRÓPRIO usuário solicita saque (userId da sessão).
    const affiliate = await tx.affiliate.findFirst({
      where: { id: input.affiliateId, userId: input.userId },
      select: { id: true, pixKeyType: true, pixKeyMasked: true },
    });
    if (!affiliate) {
      throw new PayoutError('NOT_FOUND', 'Afiliado não encontrado.');
    }
    if (!affiliate.pixKeyType || !affiliate.pixKeyMasked) {
      throw new PayoutError('NO_PIX_KEY', 'Cadastre sua chave PIX antes de solicitar um saque.');
    }

    // Um saque aberto por vez (anti double-spend estrutural).
    const open = await tx.affiliatePayout.findFirst({
      where: { affiliateId: affiliate.id, status: 'REQUESTED' },
      select: { id: true },
    });
    if (open) {
      throw new PayoutError('PENDING_PAYOUT_EXISTS', 'Você já tem um saque em análise.');
    }

    // Saldo calculado AQUI, dentro da transação, pós-lock.
    const eligible = await tx.affiliateCommission.findMany({
      where: { affiliateId: affiliate.id, status: 'AVAILABLE', payoutId: null },
      select: { id: true, amountCents: true },
    });
    const balanceCents = eligible.reduce((acc, row) => acc + row.amountCents, 0);
    if (balanceCents < settings.minimumPayoutCents) {
      throw new PayoutError('BALANCE_BELOW_MINIMUM', 'Saldo abaixo do mínimo para saque.', {
        balanceCents,
        minimumPayoutCents: settings.minimumPayoutCents,
      });
    }

    const payout = await tx.affiliatePayout.create({
      data: {
        affiliateId: affiliate.id,
        amountCents: balanceCents,
        // Snapshot da chave no momento do saque (a chave pode mudar depois).
        pixKeyType: affiliate.pixKeyType,
        pixKeyMasked: affiliate.pixKeyMasked,
      },
    });

    // Reserva as comissões: saem do saldo disponível, ficam vinculadas.
    await tx.affiliateCommission.updateMany({
      where: { id: { in: eligible.map((row) => row.id) } },
      data: { payoutId: payout.id },
    });

    await tx.auditLog.create({
      data: {
        action: 'affiliate.payout_requested',
        userId: input.userId,
        metadata: {
          payoutId: payout.id,
          affiliateId: affiliate.id,
          amountCents: balanceCents,
        },
      },
    });

    return { payoutId: payout.id, amountCents: balanceCents };
  });
}

/** Afiliado cancela o próprio saque ainda REQUESTED (libera as comissões). */
export async function cancelPayout(input: {
  affiliateId: string;
  userId: string;
  payoutId: string;
}): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Affiliate" WHERE id = ${input.affiliateId} FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new PayoutError('NOT_FOUND', 'Afiliado não encontrado.');
    }

    const payout = await tx.affiliatePayout.findFirst({
      where: { id: input.payoutId, affiliateId: input.affiliateId },
      select: { id: true, status: true },
    });
    if (!payout) {
      throw new PayoutError('NOT_FOUND', 'Saque não encontrado.');
    }
    if (payout.status !== 'REQUESTED') {
      throw new PayoutError('INVALID_STATE', 'Somente saques em análise podem ser cancelados.');
    }

    // Devolve as comissões ao saldo (reserva liberada).
    await tx.affiliateCommission.updateMany({
      where: { payoutId: payout.id },
      data: { payoutId: null },
    });
    await tx.affiliatePayout.update({
      where: { id: payout.id },
      data: { status: 'CANCELED', processedAt: new Date(), notes: 'Cancelado pelo afiliado.' },
    });

    await tx.auditLog.create({
      data: {
        action: 'affiliate.payout_canceled',
        userId: input.userId,
        metadata: { payoutId: payout.id, affiliateId: input.affiliateId },
      },
    });
  });
}

/**
 * Admin marca o saque como PAGO (pagamento feito FORA do sistema, ex.:
 * PIX pelo app do banco). Registra comprovante/referência, data, admin e
 * notas; as comissões vinculadas passam AVAILABLE → PAID. Arquitetura
 * preparada para futura integração PIX automática (spec §28).
 */
export async function payPayout(input: {
  payoutId: string;
  adminUserId: string;
  externalReference: string | null;
  notes: string | null;
}): Promise<{ amountCents: number; affiliateId: string }> {
  return prisma.$transaction(async (tx) => {
    const payout = await tx.affiliatePayout.findUnique({
      where: { id: input.payoutId },
      select: { id: true, status: true, amountCents: true, affiliateId: true },
    });
    if (!payout) {
      throw new PayoutError('NOT_FOUND', 'Saque não encontrado.');
    }
    if (payout.status !== 'REQUESTED') {
      throw new PayoutError(
        'INVALID_STATE',
        'Somente saques em análise podem ser marcados como pagos.',
      );
    }

    await tx.affiliatePayout.update({
      where: { id: payout.id },
      data: {
        status: 'PAID',
        processedAt: new Date(),
        processedById: input.adminUserId,
        externalReference: input.externalReference,
        notes: input.notes,
      },
    });
    await tx.affiliateCommission.updateMany({
      where: { payoutId: payout.id },
      data: { status: 'PAID', paidAt: new Date() },
    });

    await tx.auditLog.create({
      data: {
        action: 'admin.payout_paid',
        userId: input.adminUserId,
        metadata: {
          payoutId: payout.id,
          affiliateId: payout.affiliateId,
          amountCents: payout.amountCents,
          externalReference: input.externalReference,
        },
      },
    });

    return { amountCents: payout.amountCents, affiliateId: payout.affiliateId };
  });
}
