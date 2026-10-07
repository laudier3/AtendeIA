'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { subscribePlanSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import { BillingConfigError, createCheckoutSession } from '@/lib/billing/stripe';
import { setSubscriptionCancellationAtPeriodEnd } from '@/lib/billing/payment-methods';
import { setPlansModalDismissed } from '@/lib/plan-modal';
import { ACTIVE_SUBSCRIPTION_STATUSES, getSubscriptionForTenant } from '@/lib/subscription';

/**
 * Server Actions de cobrança (Fase 3, checkout embutido na Fase 10). O
 * preço NUNCA vem do client — só o planCode (validado por Zod); preço,
 * moeda e limites são lidos do banco no servidor (§34). O checkout é real
 * (Stripe) e EMBUTIDO: a action devolve o client_secret para o
 * `<EmbeddedCheckout/>` do client — sem redirect para fora do site.
 */

export type BillingState = {
  message?: string;
  /** client_secret do Embedded Checkout (abre o iframe de pagamento). */
  clientSecret?: string;
};

const GENERIC_CHECKOUT_ERROR = 'Não foi possível iniciar o checkout. Tente novamente em instantes.';

/**
 * Assinar um plano: valida sessão/permissão → plano no banco → checkout
 * embutido na Stripe → auditoria → dismiss do modal → client_secret para
 * o client. Tenant em TRIALING não inicia novo checkout (modelo de 1
 * linha por tenant — evita subscription órfã na Stripe).
 */
export async function subscribeAction(
  _prevState: BillingState,
  formData: FormData,
): Promise<BillingState> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');

  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para assinar planos.' };
  }

  const parsed = subscribePlanSchema.safeParse({ planCode: formData.get('planCode') });
  if (!parsed.success) return { message: 'Plano inválido.' };

  const plan = await prisma.plan.findUnique({ where: { code: parsed.data.planCode } });
  // Plano inexistente ou DESATIVADO no admin não inicia checkout.
  if (!plan || !plan.active) return { message: 'Plano não encontrado.' };

  const current = await getSubscriptionForTenant(user.tenant.id);
  if (
    current &&
    ACTIVE_SUBSCRIPTION_STATUSES.includes(current.status) &&
    current.plan.code === plan.code
  ) {
    return { message: 'Você já é assinante deste plano.' };
  }
  if (current && current.status === 'TRIALING') {
    return {
      message:
        'Você já está no teste grátis deste plano. O pagamento começa automaticamente ao fim dos 7 dias.',
    };
  }

  // Sem a chave pública o iframe do Embedded Checkout não renderiza —
  // falha-fechada honesta em vez de botão que abre vazio (spec §40).
  if (!process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY) {
    return {
      message:
        'Pagamento não configurado neste servidor (NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY). Fale com o suporte.',
    };
  }

  let clientSecret: string;
  try {
    ({ clientSecret } = await createCheckoutSession({
      tenantId: user.tenant.id,
      userEmail: user.email,
      planId: plan.id,
      planCode: plan.code,
    }));
  } catch (error) {
    if (error instanceof BillingConfigError) return { message: error.message };
    console.error('[billing] falha ao iniciar checkout:', error);
    return { message: GENERIC_CHECKOUT_ERROR };
  }

  await prisma.auditLog.create({
    data: { action: 'billing.checkout_started', userId: user.id, tenantId: user.tenant.id },
  });
  // O usuário está resolvendo a assinatura agora — o modal não precisa
  // incomodar nesta sessão mesmo que o webhook demore.
  await setPlansModalDismissed();

  return { clientSecret };
}

/** "Agora não" do modal de planos: dismiss por cookie + refresh do painel. */
export async function dismissPlansModalAction(): Promise<void> {
  await setPlansModalDismissed();
  revalidatePath('/painel', 'layout');
}

export type CancelSubscriptionState = {
  message?: string;
  ok?: boolean;
};

const GENERIC_CANCEL_ERROR =
  'Não foi possível alterar o cancelamento. Tente novamente em instantes.';

/**
 * Agenda (cancel = 'true') ou desfaz (cancel = 'false') o cancelamento da
 * assinatura no fim do período — acesso continua até lá e nada mais é
 * cobrado. O valor vem de hidden input (não há dado livre — sem Zod); a
 * mensagem de sucesso é montada no client, que tem a data final.
 */
export async function cancelSubscriptionAction(
  _prevState: CancelSubscriptionState,
  formData: FormData,
): Promise<CancelSubscriptionState> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');

  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para cancelar a assinatura.', ok: false };
  }

  const cancel = formData.get('cancel') === 'true';

  let result: Awaited<ReturnType<typeof setSubscriptionCancellationAtPeriodEnd>>;
  try {
    result = await setSubscriptionCancellationAtPeriodEnd(user.tenant.id, cancel);
  } catch (error) {
    if (error instanceof BillingConfigError) return { message: error.message, ok: false };
    console.error('[billing] falha ao alterar cancelamento:', error);
    return { message: GENERIC_CANCEL_ERROR, ok: false };
  }

  if (!result.ok) return { message: result.message, ok: false };

  await prisma.auditLog.create({
    data: {
      action: cancel ? 'billing.cancel_requested' : 'billing.cancel_undone',
      userId: user.id,
      tenantId: user.tenant.id,
    },
  });
  // O badge da seção Planos (plans-section) compartilha o getBillingOverview.
  revalidatePath('/painel');
  revalidatePath('/painel/configuracoes');

  return { ok: true };
}
