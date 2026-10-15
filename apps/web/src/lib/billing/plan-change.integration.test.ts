/**
 * Integração da troca de plano (Feature 4): Stripe mockada em nível de
 * SDK (sem rede), banco REAL. Cobre o contrato da prorata — upgrade
 * cobra a diferença NA HORA (create_prorations), downgrade e trial não
 * cobram nada agora (none) —, a limpeza de cancel_at_period_end, a
 * sincronização IMEDIATA do estado local (planId do tenant + audit) e as
 * falhas honestas (mesmo plano, sem assinatura, plano inativo).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const stripeMock = vi.hoisted(() => ({
  subscriptions: { retrieve: vi.fn(), update: vi.fn() },
  products: { create: vi.fn() },
  prices: { create: vi.fn() },
}));
vi.mock('stripe', () => ({
  default: class {
    subscriptions = stripeMock.subscriptions;
    products = stripeMock.products;
    prices = stripeMock.prices;
  },
}));

import { prisma } from '@smartatende/database';
import { changeSubscriptionPlan, PlanChangeError } from '@/lib/billing/stripe';

const runId = randomUUID().slice(0, 8);
const NOW_SECONDS = Math.floor(Date.now() / 1000);

let tenantId = '';
let starterId = '';
let proId = '';
let businessId = '';
let inactiveId = '';

function makeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub_change_1',
    status: 'active',
    cancel_at_period_end: false,
    current_period_start: NOW_SECONDS - 86_400,
    current_period_end: NOW_SECONDS + 30 * 86_400,
    trial_end: null,
    created: NOW_SECONDS - 86_400,
    metadata: { tenantId: '', planCode: 'STARTER' },
    items: { data: [{ id: 'si_change_1' }] },
    ...overrides,
  };
}

beforeEach(() => {
  stripeMock.subscriptions.retrieve.mockReset();
  stripeMock.subscriptions.update.mockReset();
  // ensurePriceForPlan cria Product/Price sob demanda com IDs únicos por
  // plano (Plan.stripePriceId é @unique — um id fixo colidiria).
  stripeMock.products.create.mockImplementation(
    (args: { name: string; metadata?: { planCode?: string } }) =>
      Promise.resolve({ id: `prod_${args.metadata?.planCode ?? args.name}` }),
  );
  stripeMock.prices.create.mockImplementation((args: { product: string; unit_amount: number }) =>
    Promise.resolve({ id: `price_${args.product}_${args.unit_amount}` }),
  );
});

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = `sk_test_change_${runId}`;

  const [starter, pro, business] = await Promise.all([
    prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } }),
    prisma.plan.findUniqueOrThrow({ where: { code: 'PRO' } }),
    prisma.plan.findUniqueOrThrow({ where: { code: 'BUSINESS' } }),
  ]);
  starterId = starter.id;
  proId = pro.id;
  businessId = business.id;

  // Plano DESATIVADO: catálogo e troca não aceitam.
  const inactive = await prisma.plan.create({
    data: {
      code: `off-${runId}`,
      name: 'Plano Desativado',
      priceCents: 99900,
      currency: 'BRL',
      limits: {},
      active: false,
    },
  });
  inactiveId = inactive.id;

  const tenant = await prisma.tenant.create({
    data: { slug: `change-${runId}`, name: 'Change Tenant', planId: starterId },
  });
  tenantId = tenant.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.plan.deleteMany({ where: { id: inactiveId } });
  await prisma.$disconnect();
});

/** Assinatura local do tenant pronta para troca (ACTIVE no Starter). */
async function seedActiveSubscription(): Promise<void> {
  await prisma.subscription.upsert({
    where: { tenantId },
    create: {
      tenantId,
      planId: starterId,
      status: 'ACTIVE',
      stripeCustomerId: 'cus_change_1',
      stripeSubscriptionId: 'sub_change_1',
      currentPeriodStart: new Date((NOW_SECONDS - 86_400) * 1000),
      currentPeriodEnd: new Date((NOW_SECONDS + 30 * 86_400) * 1000),
    },
    update: {},
  });
}

describe('changeSubscriptionPlan — integração', () => {
  it('upgrade ACTIVE → cobra prorata na hora e sincroniza plano no banco', async () => {
    await seedActiveSubscription();
    // 1ª: estado ANTES da troca; 2ª: o objeto retornado pela Stripe após
    // o update (é dele que o estado local sincroniza).
    stripeMock.subscriptions.retrieve
      .mockResolvedValueOnce(makeSubscription())
      .mockResolvedValueOnce(makeSubscription({ metadata: { tenantId, planCode: 'PRO' } }));

    const result = await changeSubscriptionPlan(tenantId, 'PRO');

    expect(result).toEqual({
      changed: true,
      prorated: true,
      cancelScheduledCleared: false,
      targetPlanCode: 'PRO',
    });
    // Contrato da Stripe: item trocado, prorata criada e cobrada agora,
    // cancelamento agendado limpo e metadata do plano novo.
    expect(stripeMock.subscriptions.update).toHaveBeenCalledWith(
      'sub_change_1',
      expect.objectContaining({
        items: [{ id: 'si_change_1', price: expect.any(String) as string }],
        proration_behavior: 'create_prorations',
        cancel_at_period_end: false,
        metadata: expect.objectContaining({ tenantId, planCode: 'PRO' }) as unknown,
      }),
    );
    // Estado local sincronizado IMEDIATAMENTE (não espera webhook).
    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { tenantId },
      include: { plan: true },
    });
    expect(subscription.plan.code).toBe('PRO');
    expect(subscription.status).toBe('ACTIVE');
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).planId).toBe(proId);
    await expect(
      prisma.auditLog.findFirst({ where: { tenantId, action: 'billing.plan_changed' } }),
    ).resolves.not.toBeNull();
  });

  it('downgrade ACTIVE → sem cobrança agora (none), vale no próximo ciclo', async () => {
    // Assinatura no BUSINESS caindo para PRO.
    await prisma.subscription.update({
      where: { tenantId },
      data: { planId: businessId, status: 'ACTIVE' },
    });
    await prisma.tenant.update({ where: { id: tenantId }, data: { planId: businessId } });
    stripeMock.subscriptions.retrieve
      .mockResolvedValueOnce(makeSubscription({ metadata: { tenantId, planCode: 'BUSINESS' } }))
      .mockResolvedValueOnce(makeSubscription({ metadata: { tenantId, planCode: 'PRO' } }));

    const result = await changeSubscriptionPlan(tenantId, 'PRO');

    expect(result.prorated).toBe(false);
    expect(stripeMock.subscriptions.update).toHaveBeenCalledWith(
      'sub_change_1',
      expect.objectContaining({ proration_behavior: 'none' }),
    );
    const subscription = await prisma.subscription.findUniqueOrThrow({
      where: { tenantId },
      include: { plan: true },
    });
    expect(subscription.plan.code).toBe('PRO');
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).planId).toBe(proId);
  });

  it('trial: upgrade NÃO cobra agora (a 1ª fatura real nasce no fim do teste)', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: {
        planId: starterId,
        status: 'TRIALING',
        trialEndsAt: new Date((NOW_SECONDS + 6 * 86_400) * 1000),
      },
    });
    await prisma.tenant.update({ where: { id: tenantId }, data: { planId: starterId } });
    const trialingSub = makeSubscription({
      status: 'trialing',
      trial_end: NOW_SECONDS + 6 * 86_400,
    });
    stripeMock.subscriptions.retrieve.mockResolvedValueOnce(trialingSub).mockResolvedValueOnce(
      makeSubscription({
        status: 'trialing',
        trial_end: NOW_SECONDS + 6 * 86_400,
        metadata: { tenantId, planCode: 'BUSINESS' },
      }),
    );

    const result = await changeSubscriptionPlan(tenantId, 'BUSINESS');

    expect(result.prorated).toBe(false);
    expect(stripeMock.subscriptions.update).toHaveBeenCalledWith(
      'sub_change_1',
      expect.objectContaining({ proration_behavior: 'none' }),
    );
    // trialEndsAt acompanha o STATUS local (continua TRIALING).
    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.status).toBe('TRIALING');
    expect(subscription.trialEndsAt).not.toBeNull();
  });

  it('trocar com cancelamento agendado limpa cancel_at_period_end e avisa', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { planId: starterId, status: 'ACTIVE', cancelAtPeriodEnd: true },
    });
    await prisma.tenant.update({ where: { id: tenantId }, data: { planId: starterId } });
    // Após o update a Stripe devolve cancel_at_period_end: false — o banco
    // sincroniza desse 2º objeto (não do estado antigo).
    stripeMock.subscriptions.retrieve
      .mockResolvedValueOnce(makeSubscription({ cancel_at_period_end: true }))
      .mockResolvedValueOnce(makeSubscription({ cancel_at_period_end: false }));

    const result = await changeSubscriptionPlan(tenantId, 'PRO');

    expect(result.cancelScheduledCleared).toBe(true);
    expect(stripeMock.subscriptions.update).toHaveBeenCalledWith(
      'sub_change_1',
      expect.objectContaining({ cancel_at_period_end: false }),
    );
    const subscription = await prisma.subscription.findUniqueOrThrow({ where: { tenantId } });
    expect(subscription.cancelAtPeriodEnd).toBe(false);
  });

  it('mesmo plano → PlanChangeError sem tocar na Stripe', async () => {
    await prisma.subscription.update({
      where: { tenantId },
      data: { planId: proId, status: 'ACTIVE' },
    });
    await expect(changeSubscriptionPlan(tenantId, 'PRO')).rejects.toBeInstanceOf(PlanChangeError);
    expect(stripeMock.subscriptions.update).not.toHaveBeenCalled();
  });

  it('sem assinatura Stripe → PlanChangeError (o caminho é o checkout)', async () => {
    await prisma.subscription.deleteMany({ where: { tenantId } });
    await expect(changeSubscriptionPlan(tenantId, 'PRO')).rejects.toBeInstanceOf(PlanChangeError);
    expect(stripeMock.subscriptions.update).not.toHaveBeenCalled();
  });

  it('plano alvo desativado → PlanChangeError', async () => {
    await seedActiveSubscription();
    await expect(changeSubscriptionPlan(tenantId, `off-${runId}`)).rejects.toBeInstanceOf(
      PlanChangeError,
    );
    expect(stripeMock.subscriptions.update).not.toHaveBeenCalled();
  });
});
