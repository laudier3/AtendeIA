/**
 * Integração do programa de afiliados (spec §38): banco REAL (projeto
 * `integration` do Vitest; globalSetup exige Postgres). Nada de negócio é
 * mockado — só `server-only` (não-React). Cobre o fluxo completo:
 *
 *   afiliado criado → link acessado → visitante cadastra → referral
 *   SIGNED_UP → cliente assina (webhook) → comissão PENDING → pagamento
 *   confirmado → AVAILABLE → afiliado solicita saque → admin paga → PAID.
 *
 * E as garantias estruturais: replay nunca duplica, autoindicação é
 * rejeitada, cookie adulterado não atribui, saque concorrente só passa
 * UMA vez e o valor do saque é sempre calculado no backend.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { prisma } from '@smartatende/database';
import {
  attributeReferralOnSignup,
  createAffiliate,
  createCommissionForSubscription,
  getAffiliateDashboardData,
  recordReferralClick,
  reverseCommissionsForSubscription,
  updateAffiliatePixKey,
} from '@/lib/affiliate/affiliate-core';
import {
  getAffiliateBalance,
  payPayout,
  PayoutError,
  requestPayout,
} from '@/lib/affiliate/payout-core';
import { decryptSecret } from '@/lib/whatsapp/crypto';
import {
  createVisitorId,
  signReferralCookie,
  visitorHashOf,
} from '@/lib/affiliate/referral-cookie';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const VALID_CPF = '52998224725';

let affiliateUserId = '';
let affiliateId = '';
let affiliateCode = '';
let referredUserId = '';
let referredTenantId = '';
let subscriptionId = '';
let visitorId = '';

/** Cookie assinado válido para o afiliado do teste (como o link planta). */
function signedCookie(overrides: { visitorId?: string; code?: string } = {}) {
  return signReferralCookie(
    {
      code: overrides.code ?? affiliateCode,
      visitorId: overrides.visitorId ?? visitorId,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    AUTH_SECRET,
  );
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para o cookie assinado.');
  }
  const starter = await prisma.plan.findUnique({ where: { code: 'STARTER' } });
  if (!starter) throw new Error('Seed ausente — rode `npm run db:seed` antes dos testes.');

  const [affiliateUser, referredUser, tenant] = await Promise.all([
    prisma.user.create({
      data: { email: `aff-${runId}@teste.local`, name: 'Afiliado Teste', passwordHash: null },
    }),
    prisma.user.create({
      data: { email: `ref-${runId}@teste.local`, name: 'Cliente Indicado', passwordHash: null },
    }),
    prisma.tenant.create({
      data: { slug: `aff-${runId}`, name: 'Tenant Indicado', planId: starter.id },
    }),
  ]);
  affiliateUserId = affiliateUser.id;
  referredUserId = referredUser.id;
  referredTenantId = tenant.id;

  // Cadastro real: o indicado vira OWNER do próprio tenant.
  await prisma.userTenant.create({
    data: { userId: referredUser.id, tenantId: tenant.id, role: 'OWNER' },
  });

  visitorId = createVisitorId();
});

/** Tenant novo (como o cadastro real cria) para atribuições secundárias. */
async function makeTenant(label: string): Promise<string> {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `aff-${label}-${runId}`, name: `Tenant ${label}`, planId: starter.id },
  });
  return tenant.id;
}

afterAll(async () => {
  // Todos os usuários/tenants do teste carregam o runId no e-mail/slug.
  // Deleção em cascata a partir dos usuários: Affiliate → clicks, referrals,
  // comissões, saques, histórico de PIX; Subscription via tenant.
  await prisma.user.deleteMany({ where: { email: { contains: runId } } });
  await prisma.tenant.deleteMany({ where: { slug: { contains: runId } } });
});

describe('criação do afiliado', () => {
  it('cria com código aleatório (não sequencial) e é idempotente', async () => {
    const created = await createAffiliate(affiliateUserId);
    affiliateId = created.id;
    affiliateCode = created.code;

    expect(created.code).toMatch(/^[A-Za-z0-9_-]{12}$/); // 9 bytes base64url
    expect(created.status).toBe('ACTIVE');

    // Segunda chamada devolve o MESMO afiliado (nunca duplica).
    const again = await createAffiliate(affiliateUserId);
    expect(again.id).toBe(created.id);
    expect(again.code).toBe(created.code);

    const count = await prisma.affiliate.count({ where: { userId: affiliateUserId } });
    expect(count).toBe(1);
  });
});

describe('clique no link (?ref=code)', () => {
  it('registra clique e cria referral ATTRIBUTED', async () => {
    const ok = await recordReferralClick(affiliateCode, visitorId);
    expect(ok).toBe(true);

    const referral = await prisma.referral.findUnique({
      where: { visitorHash: visitorHashOf(visitorId) },
    });
    expect(referral?.status).toBe('ATTRIBUTED');
    expect(referral?.affiliateId).toBe(affiliateId);

    const clickCount = await prisma.affiliateClick.count({ where: { affiliateId } });
    expect(clickCount).toBeGreaterThanOrEqual(1);
  });

  it('código inexistente não planta nada', async () => {
    expect(await recordReferralClick('codigo-que-nao-existe', createVisitorId())).toBe(false);
  });

  it('afiliado desativado para de converter', async () => {
    const disabled = await createAffiliate(
      (await prisma.user.create({ data: { email: `aff-dis-${runId}@teste.local`, name: 'X' } })).id,
    );
    await prisma.affiliate.update({
      where: { id: disabled.id },
      data: { status: 'DISABLED' },
    });
    const visitor = createVisitorId();
    expect(await recordReferralClick(disabled.code, visitor)).toBe(false);
    expect(
      await prisma.referral.findUnique({ where: { visitorHash: visitorHashOf(visitor) } }),
    ).toBeNull();
  });

  it('último clique vence enquanto ATTRIBUTED (muda o afiliado)', async () => {
    const other = await createAffiliate(
      (await prisma.user.create({ data: { email: `aff-b-${runId}@teste.local`, name: 'Y' } })).id,
    );
    const visitor = createVisitorId();
    await recordReferralClick(affiliateCode, visitor);
    await recordReferralClick(other.code, visitor);

    const referral = await prisma.referral.findUnique({
      where: { visitorHash: visitorHashOf(visitor) },
    });
    expect(referral?.affiliateId).toBe(other.id);
  });
});

describe('atribuição no cadastro', () => {
  it('cookie assinado válido reivindica a indicação (SIGNED_UP)', async () => {
    const result = await attributeReferralOnSignup({
      userId: referredUserId,
      tenantId: referredTenantId,
      cookieValue: signedCookie(),
      authSecret: AUTH_SECRET,
    });
    expect(result).toBe('attributed');

    const referral = await prisma.referral.findUnique({
      where: { visitorHash: visitorHashOf(visitorId) },
    });
    expect(referral?.status).toBe('SIGNED_UP');
    expect(referral?.referredUserId).toBe(referredUserId);
    expect(referral?.tenantId).toBe(referredTenantId);
  });

  it('reivindicação repetida é rejeitada (indicação imutável)', async () => {
    const other = await createAffiliate(
      (await prisma.user.create({ data: { email: `aff-c-${runId}@teste.local`, name: 'Z' } })).id,
    );
    const visitor = createVisitorId();
    await recordReferralClick(other.code, visitor);
    const user = await prisma.user.create({
      data: { email: `ref-c-${runId}@teste.local`, name: 'Ref C' },
    });
    const ownTenant = await makeTenant('c');
    const first = await attributeReferralOnSignup({
      userId: user.id,
      tenantId: ownTenant,
      cookieValue: signedCookie({ visitorId: visitor, code: other.code }),
      authSecret: AUTH_SECRET,
    });
    expect(first).toBe('attributed');

    // Novo clique de OUTRO afiliado no mesmo visitante: não troca o dono.
    await recordReferralClick(affiliateCode, visitor);
    const referral = await prisma.referral.findUnique({
      where: { visitorHash: visitorHashOf(visitor) },
    });
    expect(referral?.affiliateId).toBe(other.id);
  });

  it('autoindicação é rejeitada (afiliado não indica a própria conta)', async () => {
    const visitor = createVisitorId();
    await recordReferralClick(affiliateCode, visitor);
    const result = await attributeReferralOnSignup({
      userId: affiliateUserId, // o PRÓPRIO afiliado se cadastrando
      tenantId: referredTenantId,
      cookieValue: signedCookie({ visitorId: visitor }),
      authSecret: AUTH_SECRET,
    });
    expect(result).toBe('none');
    const referral = await prisma.referral.findUnique({
      where: { visitorHash: visitorHashOf(visitor) },
    });
    expect(referral?.status).toBe('ATTRIBUTED'); // nunca reivindicada
  });

  it('cookie adulterado ou de outra chave não atribui', async () => {
    const visitor = createVisitorId();
    await recordReferralClick(affiliateCode, visitor);
    const tampered = signedCookie({ visitorId: visitor }).replace(/^[^.]+/, 'ATACANTE123');
    const result = await attributeReferralOnSignup({
      userId: (
        await prisma.user.create({ data: { email: `ref-d-${runId}@teste.local`, name: 'D' } })
      ).id,
      tenantId: referredTenantId,
      cookieValue: tampered,
      authSecret: AUTH_SECRET,
    });
    expect(result).toBe('none');
  });

  it('cookie expirado (fora da janela de atribuição) vira EXPIRED', async () => {
    const visitor = createVisitorId();
    await recordReferralClick(affiliateCode, visitor);

    // Janela de 30 dias vencida: attributedAt de 31 dias atrás.
    await prisma.referral.update({
      where: { visitorHash: visitorHashOf(visitor) },
      data: { attributedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) },
    });

    const cookie = signReferralCookie(
      {
        code: affiliateCode,
        visitorId: visitor,
        // exp do cookie continua válido — é a janela do BANCO que expirou.
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      AUTH_SECRET,
    );
    const result = await attributeReferralOnSignup({
      userId: (
        await prisma.user.create({ data: { email: `ref-e-${runId}@teste.local`, name: 'E' } })
      ).id,
      tenantId: referredTenantId,
      cookieValue: cookie,
      authSecret: AUTH_SECRET,
    });
    expect(result).toBe('none');
    const referral = await prisma.referral.findUnique({
      where: { visitorHash: visitorHashOf(visitor) },
    });
    expect(referral?.status).toBe('EXPIRED');
  });

  it('EXPIRED é RECUPERÁVEL: novo clique renova a janela e reatribui', async () => {
    const visitor = createVisitorId();
    await recordReferralClick(affiliateCode, visitor);
    // Simula janela vencida sem cadastro.
    await prisma.referral.update({
      where: { visitorHash: visitorHashOf(visitor) },
      data: { status: 'EXPIRED', attributedAt: new Date(Date.now() - 40 * 86_400_000) },
    });

    // Novo clique do MESMO visitante: reabre para ATTRIBUTED com janela nova.
    expect(await recordReferralClick(affiliateCode, visitor)).toBe(true);
    const reopened = await prisma.referral.findUnique({
      where: { visitorHash: visitorHashOf(visitor) },
    });
    expect(reopened?.status).toBe('ATTRIBUTED');
    expect(reopened!.attributedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);

    // E a atribuição volta a funcionar de ponta a ponta.
    const ownTenant = await makeTenant('f');
    const result = await attributeReferralOnSignup({
      userId: (
        await prisma.user.create({ data: { email: `ref-f-${runId}@teste.local`, name: 'F' } })
      ).id,
      tenantId: ownTenant,
      cookieValue: signedCookie({ visitorId: visitor }),
      authSecret: AUTH_SECRET,
    });
    expect(result).toBe('attributed');
  });
});

describe('comissão por conversão elegível (R$ 20,00)', () => {
  it('nasce PENDING no checkout e AVAILABLE na confirmação de pagamento', async () => {
    // Subscription do tenant indicado (o que o webhook do checkout cria).
    const subscription = await prisma.subscription.upsert({
      where: { tenantId: referredTenantId },
      create: {
        tenantId: referredTenantId,
        planId: (await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } })).id,
        stripeSubscriptionId: `sub_aff_${runId}`,
      },
      update: {},
    });
    subscriptionId = subscription.id;

    const pending = await createCommissionForSubscription({
      subscriptionId: subscription.id,
      tenantId: referredTenantId,
      planCode: 'STARTER',
      sourceEventId: `evt_checkout_${runId}`,
      paymentConfirmed: false,
    });
    expect(pending).toEqual({ kind: 'created', status: 'PENDING' });

    const commission = await prisma.affiliateCommission.findFirst({
      where: { subscriptionId: subscription.id },
    });
    expect(commission?.amountCents).toBe(2000); // R$ 20,00 — constante única
    expect(commission?.currency).toBe('BRL');
    expect(commission?.status).toBe('PENDING');

    // Webhook invoice.paid (evento DIFERENTE) confirma.
    const confirmed = await createCommissionForSubscription({
      subscriptionId: subscription.id,
      tenantId: referredTenantId,
      planCode: 'STARTER',
      sourceEventId: `evt_invoice_${runId}`,
      paymentConfirmed: true,
    });
    expect(confirmed).toEqual({ kind: 'confirmed', status: 'AVAILABLE' });

    // Referral virou CONVERTED.
    const referral = await prisma.referral.findUnique({
      where: { visitorHash: visitorHashOf(visitorId) },
    });
    expect(referral?.status).toBe('CONVERTED');
  });

  it('replay dos MESMOS eventos NUNCA duplica a comissão', async () => {
    const again = await createCommissionForSubscription({
      subscriptionId,
      tenantId: referredTenantId,
      planCode: 'STARTER',
      sourceEventId: `evt_checkout_${runId}`,
      paymentConfirmed: false,
    });
    expect(again.kind).toBe('existing');

    const againPaid = await createCommissionForSubscription({
      subscriptionId,
      tenantId: referredTenantId,
      planCode: 'STARTER',
      sourceEventId: `evt_invoice_${runId}`,
      paymentConfirmed: true,
    });
    expect(againPaid.kind).toBe('existing');

    const count = await prisma.affiliateCommission.count({ where: { subscriptionId } });
    expect(count).toBe(1);
  });

  it('plano não elegível não gera comissão', async () => {
    // Plano fora da lista elegível (default: STARTER, PRO, BUSINESS).
    const other = await prisma.tenant.create({
      data: {
        slug: `aff-nonelig-${runId}`,
        name: 'Não elegível',
        planId: (await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } })).id,
      },
    });
    const sub = await prisma.subscription.create({
      data: { tenantId: other.id, planId: other.planId, stripeSubscriptionId: `sub_ne_${runId}` },
    });
    const result = await createCommissionForSubscription({
      subscriptionId: sub.id,
      tenantId: other.id,
      planCode: 'PLANO_FORA_DO_CATALOGO',
      sourceEventId: `evt_ne_${runId}`,
      paymentConfirmed: true,
    });
    expect(result.kind).toBe('none');
  });

  it('indicação cujo usuário NÃO é o dono do tenant não converte', async () => {
    const intruderTenant = await makeTenant('intruder');
    const sub = await prisma.subscription.create({
      data: {
        tenantId: intruderTenant,
        planId: (await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } })).id,
        stripeSubscriptionId: `sub_no_${runId}`,
      },
    });
    const visitor = createVisitorId();
    await recordReferralClick(affiliateCode, visitor);
    const nonOwner = await prisma.user.create({
      data: { email: `ref-no-${runId}@teste.local`, name: 'Não Dono' },
    });
    await prisma.referral.update({
      where: { visitorHash: visitorHashOf(visitor) },
      data: {
        status: 'SIGNED_UP',
        tenantId: intruderTenant,
        referredUserId: nonOwner.id,
        signedUpAt: new Date(),
      },
    });

    const result = await createCommissionForSubscription({
      subscriptionId: sub.id,
      tenantId: intruderTenant,
      planCode: 'STARTER',
      sourceEventId: `evt_no_${runId}`,
      paymentConfirmed: true,
    });
    expect(result.kind).toBe('none');
  });

  it('tenant sem indicação não gera comissão', async () => {
    const other = await prisma.tenant.create({
      data: {
        slug: `aff-noref-${runId}`,
        name: 'Sem indicação',
        planId: (await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } })).id,
      },
    });
    const sub = await prisma.subscription.create({
      data: { tenantId: other.id, planId: other.planId, stripeSubscriptionId: `sub_nr_${runId}` },
    });
    const result = await createCommissionForSubscription({
      subscriptionId: sub.id,
      tenantId: other.id,
      planCode: 'STARTER',
      sourceEventId: `evt_nr_${runId}`,
      paymentConfirmed: true,
    });
    expect(result.kind).toBe('none');
  });
});

describe('reversão por cancelamento/estorno (nunca apaga)', () => {
  it('comissão AVAILABLE é REVERSED e libera a reserva de saque', async () => {
    // Reserva a comissão em um saque, depois reverte: payoutId libera.
    // A comissão real nasce com R$ 20 (settings) — abaixo do saque mínimo;
    // o valor é ajustado aqui para exercitar o fluxo de saque do teste.
    await prisma.affiliateCommission.updateMany({
      where: { subscriptionId },
      data: { amountCents: 5000 },
    });
    const affiliate = await prisma.affiliate.findUniqueOrThrow({ where: { id: affiliateId } });
    await updateAffiliatePixKey({
      userId: affiliateUserId,
      affiliateId: affiliate.id,
      type: 'CPF',
      value: VALID_CPF,
      authSecret: AUTH_SECRET,
    });

    const payout = await requestPayout({ affiliateId: affiliate.id, userId: affiliateUserId });
    expect(payout.amountCents).toBe(5000);

    const reversed = await reverseCommissionsForSubscription(subscriptionId);
    expect(reversed).toBe(1);

    const commission = await prisma.affiliateCommission.findFirst({
      where: { subscriptionId },
    });
    expect(commission?.status).toBe('REVERSED');
    expect(commission?.payoutId).toBeNull(); // reserva liberada

    // Saque com reserva ZERADA pela reversão é cancelado automaticamente:
    // o admin nunca paga um total que não corresponde a comissões vivas.
    const after = await prisma.affiliatePayout.findUnique({ where: { id: payout.payoutId } });
    expect(after?.status).toBe('CANCELED');
    expect(after?.amountCents).toBe(5000); // histórico preserva o valor

    // Comissão nunca é apagada — só muda de status.
    const count = await prisma.affiliateCommission.count({ where: { subscriptionId } });
    expect(count).toBe(1);
  });

  it('comissão já PAGA permanece (cobrança retroativa é contábil)', async () => {
    const commission = await prisma.affiliateCommission.findFirst({
      where: { subscriptionId },
    });
    await prisma.affiliateCommission.update({
      where: { id: commission!.id },
      data: { status: 'PAID' },
    });
    const reversed = await reverseCommissionsForSubscription(subscriptionId);
    expect(reversed).toBe(0); // PAID não é tocada
    const after = await prisma.affiliateCommission.findUnique({
      where: { id: commission!.id },
    });
    expect(after?.status).toBe('PAID');
  });
});

describe('chave PIX', () => {
  it('salva ENCRIPTADA (AES-GCM), só máscara visível, com histórico', async () => {
    const affiliate = await prisma.affiliate.findUniqueOrThrow({ where: { id: affiliateId } });
    const result = await updateAffiliatePixKey({
      userId: affiliateUserId,
      affiliateId: affiliate.id,
      type: 'EMAIL',
      value: 'Joao.Pix@email.com',
      authSecret: AUTH_SECRET,
    });
    expect(result.pixKeyMasked).toBe('jo***@email.com');

    const row = await prisma.affiliate.findUniqueOrThrow({ where: { id: affiliateId } });
    expect(row.pixKeyEncrypted).not.toContain('joao.pix@email.com');
    const decrypted = decryptSecret(row.pixKeyEncrypted!, AUTH_SECRET);
    expect(decrypted).toBe('joao.pix@email.com');

    const history = await prisma.affiliatePixKeyHistory.findMany({
      where: { affiliateId },
      orderBy: { changedAt: 'desc' },
    });
    expect(history.length).toBe(2); // CPF (teste de reversão) + EMAIL
    expect(history[0]?.pixKeyMasked).toBe('jo***@email.com');
    // Histórico guarda só tipo + máscara — a chave não se repete.
    expect(JSON.stringify(history)).not.toContain('joao.pix@email.com');
  });

  it('chave inválida é rejeitada no BACKEND (nunca confiar só no client)', async () => {
    const affiliate = await prisma.affiliate.findUniqueOrThrow({ where: { id: affiliateId } });
    await expect(
      updateAffiliatePixKey({
        userId: affiliateUserId,
        affiliateId: affiliate.id,
        type: 'CPF',
        value: '11111111111',
        authSecret: AUTH_SECRET,
      }),
    ).rejects.toThrow('CPF inválido.');
  });

  it('afiliado NÃO altera a chave de outro afiliado (ownership)', async () => {
    const other = await createAffiliate(
      (await prisma.user.create({ data: { email: `aff-pix-${runId}@teste.local`, name: 'Pix' } }))
        .id,
    );
    await expect(
      updateAffiliatePixKey({
        userId: affiliateUserId, // sessão do afiliado A
        affiliateId: other.id, // tentando alterar a chave do afiliado B
        type: 'CPF',
        value: VALID_CPF,
        authSecret: AUTH_SECRET,
      }),
    ).rejects.toThrow('Afiliado não encontrado.');
  });
});

describe('saques (payouts)', () => {
  it('saldo insuficiente e sem chave PIX são rejeitados com código claro', async () => {
    // Afiliado novo, sem chave e sem saldo.
    const fresh = await createAffiliate(
      (await prisma.user.create({ data: { email: `aff-min-${runId}@teste.local`, name: 'Min' } }))
        .id,
    );
    const freshUserId = (await prisma.affiliate.findUniqueOrThrow({ where: { id: fresh.id } }))
      .userId;

    await expect(
      requestPayout({ affiliateId: fresh.id, userId: freshUserId }),
    ).rejects.toMatchObject({ code: 'NO_PIX_KEY' });

    await updateAffiliatePixKey({
      userId: freshUserId,
      affiliateId: fresh.id,
      type: 'CPF',
      value: VALID_CPF,
      authSecret: AUTH_SECRET,
    });
    await expect(
      requestPayout({ affiliateId: fresh.id, userId: freshUserId }),
    ).rejects.toMatchObject({ code: 'BALANCE_BELOW_MINIMUM' });
  });

  it('só um saque aberto por vez e cancelamento devolve o saldo', async () => {
    // O afiliado principal tem a comissão REVERSED do teste anterior — cria
    // saldo novo via comissão manualmente AVAILABLE (cenário controlado).
    // Referral já tem comissão (referralId é unique) — usa outra indicação.
    // referredUserId fica null de propósito: o @unique de Referral garante
    // um usuário por indicação e o primeiro referral já reivindicou o user.
    const visitor2 = createVisitorId();
    await recordReferralClick(affiliateCode, visitor2);
    await prisma.referral.update({
      where: { visitorHash: visitorHashOf(visitor2) },
      data: {
        status: 'SIGNED_UP',
        signedUpAt: new Date(),
      },
    });
    const referral2 = await prisma.referral.findUniqueOrThrow({
      where: { visitorHash: visitorHashOf(visitor2) },
    });
    await prisma.affiliateCommission.create({
      data: {
        affiliateId,
        referralId: referral2.id,
        amountCents: 5000,
        status: 'AVAILABLE',
        approvedAt: new Date(),
      },
    });

    expect(await getAffiliateBalance(affiliateId)).toBe(5000);

    const payout = await requestPayout({ affiliateId, userId: affiliateUserId });
    expect(payout.amountCents).toBe(5000);

    // Saldo zerou (reservado).
    expect(await getAffiliateBalance(affiliateId)).toBe(0);

    // Duplicidade: segundo saque em aberto é rejeitado.
    await expect(requestPayout({ affiliateId, userId: affiliateUserId })).rejects.toMatchObject({
      code: 'PENDING_PAYOUT_EXISTS',
    });

    // Cancelamento devolve o saldo.
    const { cancelPayout } = await import('@/lib/affiliate/payout-core');
    await cancelPayout({ affiliateId, userId: affiliateUserId, payoutId: payout.payoutId });
    expect(await getAffiliateBalance(affiliateId)).toBe(5000);
    const canceled = await prisma.affiliatePayout.findUnique({
      where: { id: payout.payoutId },
    });
    expect(canceled?.status).toBe('CANCELED');
  });

  it('admin marca como PAGO: comissões viram PAID e tudo é auditado', async () => {
    const payout = await requestPayout({ affiliateId, userId: affiliateUserId });
    expect(payout.amountCents).toBe(5000);

    const admin = await prisma.user.create({
      data: { email: `aff-admin-${runId}@teste.local`, name: 'Admin', globalRole: 'SUPER_ADMIN' },
    });
    await payPayout({
      payoutId: payout.payoutId,
      adminUserId: admin.id,
      externalReference: 'E2E-PIX-123456',
      notes: 'Pago manualmente fora do sistema.',
    });

    const paid = await prisma.affiliatePayout.findUnique({
      where: { id: payout.payoutId },
    });
    expect(paid?.status).toBe('PAID');
    expect(paid?.externalReference).toBe('E2E-PIX-123456');
    expect(paid?.processedById).toBe(admin.id);

    const commissions = await prisma.affiliateCommission.findMany({
      where: { payoutId: payout.payoutId },
    });
    expect(commissions.length).toBe(1);
    expect(commissions[0]?.status).toBe('PAID');
    expect(commissions[0]?.paidAt).not.toBeNull();

    // Pagar de novo é rejeitado (estado inválido).
    await expect(
      payPayout({
        payoutId: payout.payoutId,
        adminUserId: admin.id,
        externalReference: null,
        notes: null,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    // Auditoria registrou o pagamento com o admin responsável.
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'admin.payout_paid', userId: admin.id },
    });
    expect(audit).not.toBeNull();
  });

  it('CORRIDA: dois saques simultâneos — só UM consome o saldo', async () => {
    // Afiliado novo com exatamente UMA comissão de R$ 50 disponível.
    const raced = await createAffiliate(
      (await prisma.user.create({ data: { email: `aff-race-${runId}@teste.local`, name: 'Race' } }))
        .id,
    );
    const racedUser = (await prisma.affiliate.findUniqueOrThrow({ where: { id: raced.id } }))
      .userId;
    await updateAffiliatePixKey({
      userId: racedUser,
      affiliateId: raced.id,
      type: 'CPF',
      value: VALID_CPF,
      authSecret: AUTH_SECRET,
    });

    const visitor = createVisitorId();
    await recordReferralClick(raced.code, visitor);
    await prisma.referral.update({
      where: { visitorHash: visitorHashOf(visitor) },
      data: { status: 'SIGNED_UP', signedUpAt: new Date() },
    });
    const referral = await prisma.referral.findUniqueOrThrow({
      where: { visitorHash: visitorHashOf(visitor) },
    });
    await prisma.affiliateCommission.create({
      data: {
        affiliateId: raced.id,
        referralId: referral.id,
        amountCents: 5000,
        status: 'AVAILABLE',
        approvedAt: new Date(),
      },
    });

    const [a, b] = await Promise.allSettled([
      requestPayout({ affiliateId: raced.id, userId: racedUser }),
      requestPayout({ affiliateId: raced.id, userId: racedUser }),
    ]);

    const okCount = [a, b].filter((r) => r.status === 'fulfilled').length;
    expect(okCount).toBe(1); // lock na linha do afiliado serializa

    const payouts = await prisma.affiliatePayout.count({ where: { affiliateId: raced.id } });
    expect(payouts).toBe(1);
    expect(await getAffiliateBalance(raced.id)).toBe(0); // saldo consumido 1×
  });
});

describe('dashboard do afiliado', () => {
  it('agrega cliques, indicações, conversões e saldos de forma consistente', async () => {
    const data = await getAffiliateDashboardData(affiliateId);

    const clickCount = await prisma.affiliateClick.count({ where: { affiliateId } });
    const referralCount = await prisma.referral.count({ where: { affiliateId } });
    const convertedCount = await prisma.referral.count({
      where: { affiliateId, status: 'CONVERTED' },
    });

    expect(data.clicks).toBe(clickCount);
    expect(data.referrals).toBe(referralCount);
    expect(data.converted).toBe(convertedCount);
    // Nenhum saldo pode ser negativo e todo centavo é inteiro (sem float).
    for (const value of [
      data.availableCents,
      data.pendingCents,
      data.paidCents,
      data.canceledCents,
      data.reversedCents,
      data.totalCents,
    ]) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
    // Pago R$ 50 + comissão REVERSED não soma em nenhum saldo disponível.
    expect(data.paidCents).toBe(5000);
    expect(data.availableCents).toBe(0);
  });
});

describe('erros de saque expõem o contexto necessário', () => {
  it('PayoutError carrega saldo e mínimo para o afiliado entender', async () => {
    const fresh = await createAffiliate(
      (await prisma.user.create({ data: { email: `aff-ctx-${runId}@teste.local`, name: 'Ctx' } }))
        .id,
    );
    const freshUser = (await prisma.affiliate.findUniqueOrThrow({ where: { id: fresh.id } }))
      .userId;
    await updateAffiliatePixKey({
      userId: freshUser,
      affiliateId: fresh.id,
      type: 'CPF',
      value: VALID_CPF,
      authSecret: AUTH_SECRET,
    });

    const error = await requestPayout({
      affiliateId: fresh.id,
      userId: freshUser,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PayoutError);
    expect((error as PayoutError).code).toBe('BALANCE_BELOW_MINIMUM');
    expect((error as PayoutError).balanceCents).toBe(0);
    expect((error as PayoutError).minimumPayoutCents).toBe(5000); // R$ 50 da settings
  });
});
