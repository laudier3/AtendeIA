import 'server-only';

import { cache } from 'react';
import { prisma } from '@smartatende/database';

import { refreshSubscriptionFromStripe } from '@/lib/billing/stripe';

/**
 * Camada de dados da assinatura (Fase 3 de monetização). Toda leitura é
 * escopada pelo tenantId da sessão validada — nunca por parâmetro do
 * client. "Plano assinado" = Subscription com status ACTIVE ou PAST_DUE
 * (PAST_DUE é dunning: o Stripe ainda está cobrando, o acesso continua).
 * `Tenant.planId` permanece como plano exibido; o status real vem daqui.
 */

// Núcleo sem server-only (worker-safe) — re-exportado aqui para quem
// importa de `subscription.ts` continuar funcionando sem mudanças.
import { ACTIVE_SUBSCRIPTION_STATUSES } from './subscription-core';
export { ACTIVE_SUBSCRIPTION_STATUSES, tenantHasActiveSubscription } from './subscription-core';

/** Lançado quando uma operação exige assinatura ativa e o tenant não tem. */
export class NoActiveSubscriptionError extends Error {
  constructor() {
    super('Nenhuma assinatura ativa para este tenant');
    this.name = 'NoActiveSubscriptionError';
  }
}

export type TenantSubscription = {
  status: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING';
  cancelAtPeriodEnd: boolean;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
  /** Null na demo/seed (não se inventam IDs) — UI de cancelamento usa como gate. */
  stripeSubscriptionId: string | null;
  plan: { code: string; name: string };
};

/** Assinatura do tenant (com o plano ASSINADO — pode diferir do exibido). */
export const getSubscriptionForTenant = cache(
  async (tenantId: string): Promise<TenantSubscription | null> => {
    // Auto-cura: estado real na Stripe antes de responder (webhook pode
    // estar atrasado — cancelamento no Dashboard reflete em minutos).
    await refreshSubscriptionFromStripe(tenantId);
    const subscription = await prisma.subscription.findUnique({
      where: { tenantId },
      select: {
        status: true,
        cancelAtPeriodEnd: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        trialEndsAt: true,
        stripeSubscriptionId: true,
        plan: { select: { code: true, name: true } },
      },
    });
    return subscription;
  },
);

/** Gate de acesso a recursos pagos (WhatsApp, chat de IA). */
export const hasActiveSubscription = cache(async (tenantId: string): Promise<boolean> => {
  await refreshSubscriptionFromStripe(tenantId); // ver getSubscriptionForTenant
  const subscription = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { status: true },
  });
  return subscription !== null && ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status);
});

export type PlanSummary = {
  id: string;
  code: string;
  name: string;
  priceCents: number;
  currency: string;
  limits: Record<string, number>;
};

/**
 * Planos reais do banco, ordenados por preço (spec §34: preço no servidor).
 * Só os ATIVOS — plano desativado no admin sai do catálogo inteiro
 * (landing, modal do painel e checkout).
 */
export const getPlans = cache(async (): Promise<PlanSummary[]> => {
  const plans = await prisma.plan.findMany({
    where: { active: true },
    orderBy: { priceCents: 'asc' },
  });
  return plans.map((plan) => ({ ...plan, limits: plan.limits as Record<string, number> }));
});

export type BillingOverview = {
  /** Plano exibido no painel (Tenant.planId — sempre existe). */
  currentPlan: PlanSummary;
  /** Assinatura real (null = sem plano assinado → modal de planos). */
  subscription: TenantSubscription | null;
  hasActiveSubscription: boolean;
  plans: PlanSummary[];
};

/** Visão completa da seção "Planos": plano atual + assinatura + catálogo. */
export const getBillingOverview = cache(
  async (tenantId: string): Promise<BillingOverview | null> => {
    await refreshSubscriptionFromStripe(tenantId); // ver getSubscriptionForTenant
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      include: {
        plan: true,
        subscription: {
          select: {
            status: true,
            cancelAtPeriodEnd: true,
            currentPeriodStart: true,
            currentPeriodEnd: true,
            trialEndsAt: true,
            stripeSubscriptionId: true,
            plan: { select: { code: true, name: true } },
          },
        },
      },
    });
    if (!tenant) return null;

    const plans = await getPlans();
    return {
      currentPlan: { ...tenant.plan, limits: tenant.plan.limits as Record<string, number> },
      subscription: tenant.subscription,
      hasActiveSubscription:
        tenant.subscription !== null &&
        ACTIVE_SUBSCRIPTION_STATUSES.includes(tenant.subscription.status),
      plans,
    };
  },
);
