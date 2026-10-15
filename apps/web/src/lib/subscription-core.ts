import { prisma, SubscriptionStatus } from '@smartatende/database';

/**
 * Núcleo da assinatura SEM `server-only` nem `cache()` — usado pelo
 * worker de respostas do WhatsApp (o bundle esbuild não pode importar
 * server-only). No servidor Next, prefira `hasActiveSubscription`
 * (memoizado) de `subscription.ts`.
 */

/**
 * Status de Subscription que contam como "plano assinado". PAST_DUE é
 * dunning: o Stripe ainda está cobrando, o acesso continua. TRIALING é o
 * teste grátis de 7 dias: acesso liberado até trialEndsAt.
 */
export const ACTIVE_SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = [
  'ACTIVE',
  'PAST_DUE',
  'TRIALING',
];

/** Lançado quando uma operação exige assinatura ativa e o tenant não tem.
 * Definido no núcleo worker-safe — o worker de respostas também lança. */
export class NoActiveSubscriptionError extends Error {
  constructor() {
    super('Nenhuma assinatura ativa para este tenant');
    this.name = 'NoActiveSubscriptionError';
  }
}

/** Gate de assinatura ativa com query direta (sem memoização). */
export async function tenantHasActiveSubscription(tenantId: string): Promise<boolean> {
  const subscription = await prisma.subscription.findUnique({
    where: { tenantId },
    select: { status: true },
  });
  return subscription !== null && ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status);
}
