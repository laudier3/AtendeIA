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

/** Dica de upgrade para mensagens de limite: nomeia o próximo plano.
 * Business = plano máximo → sem dica. O teste grátis (7 dias) vale para
 * o plano escolhido no checkout e conta nas mesmas cotas. */
export function planLimitHint(planCode: string | null | undefined): string {
  switch (planCode) {
    case 'STARTER':
      return 'Faça upgrade para o Pro ou Business na aba Planos para liberar mais.';
    case 'PRO':
      return 'Faça upgrade para o Business na aba Planos para liberar mais.';
    default:
      return '';
  }
}

/** Lançado quando uma operação exige assinatura ativa e o tenant não tem.
 * Definido no núcleo worker-safe — o worker de respostas também lança.
 * Mensagem em linguagem de cliente (aparece direto no painel). */
export class NoActiveSubscriptionError extends Error {
  constructor() {
    super(
      'Sua assinatura não está ativa. Acesse a aba Planos para ativar o teste grátis de 7 dias ou contratar um plano.',
    );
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
