'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { subscribePlanSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import {
  BillingConfigError,
  changeSubscriptionPlan,
  createCheckoutSession,
  PlanChangeError,
} from '@/lib/billing/stripe';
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
  // Feature 4: assinatura ativa (ACTIVE/PAST_DUE/TRIALING) não inicia
  // checkout — um segundo checkout criaria subscription órfã na Stripe.
  // Mesmo plano: nada a fazer; outro plano: o caminho é a troca via
  // "Mudar de plano" (changeSubscriptionPlan atualiza a MESMA subscription
  // com prorata, e a UI mostra esse botão exatamente nesses casos).
  if (current && ACTIVE_SUBSCRIPTION_STATUSES.includes(current.status)) {
    if (current.plan.code === plan.code) {
      return { message: 'Você já é assinante deste plano.' };
    }
    return {
      message:
        current.status === 'TRIALING'
          ? 'Você está no teste grátis. Para trocar de plano, use "Mudar de plano" na seção Planos.'
          : 'Você já tem assinatura ativa. Use "Mudar de plano" na seção Planos para trocar sem nova cobrança indevida.',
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
    // Guarda anti duplicação: a Stripe (autoridade) já tem assinatura viva
    // para este customer mesmo com o banco desatualizado — mensagem real,
    // nunca checkout novo (nenhuma cobrança foi iniciada).
    if (error instanceof PlanChangeError) return { message: error.message };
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

export type ChangePlanState = {
  message?: string;
  ok?: boolean;
  /** Upgrade cobrado na hora (prorata) — downgrade vale no ciclo seguinte. */
  prorated?: boolean;
  /** A troca desfez um cancelamento agendado no fim do período. */
  cancelScheduledCleared?: boolean;
};

const GENERIC_CHANGE_ERROR = 'Não foi possível trocar de plano. Tente novamente em instantes.';

/**
 * Troca o plano da assinatura ativa (Feature 4): atualiza a MESMA
 * subscription na Stripe — upgrade com prorata cobrada na hora,
 * downgrade valendo a partir do próximo ciclo — e sincroniza o estado
 * local imediatamente (não depende do webhook chegar). Só o planCode
 * entra (Zod); preço e limites vêm do banco no servidor.
 */
export async function changePlanAction(
  _prevState: ChangePlanState,
  formData: FormData,
): Promise<ChangePlanState> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');

  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para trocar de plano.', ok: false };
  }

  const parsed = subscribePlanSchema.safeParse({ planCode: formData.get('planCode') });
  if (!parsed.success) return { message: 'Plano inválido.', ok: false };

  const plan = await prisma.plan.findUnique({ where: { code: parsed.data.planCode } });
  if (!plan || !plan.active) return { message: 'Plano não encontrado.', ok: false };

  const current = await getSubscriptionForTenant(user.tenant.id);
  if (!current || !ACTIVE_SUBSCRIPTION_STATUSES.includes(current.status)) {
    return {
      message: 'Você não tem assinatura ativa. Use o botão "Assinar" para começar.',
      ok: false,
    };
  }
  if (current.plan.code === plan.code) {
    return { message: 'Você já está neste plano.', ok: false };
  }

  let result: Awaited<ReturnType<typeof changeSubscriptionPlan>>;
  try {
    result = await changeSubscriptionPlan(user.tenant.id, plan.code);
  } catch (error) {
    if (error instanceof PlanChangeError) return { message: error.message, ok: false };
    if (error instanceof BillingConfigError) return { message: error.message, ok: false };
    console.error('[billing] falha ao trocar de plano:', error);
    return { message: GENERIC_CHANGE_ERROR, ok: false };
  }

  revalidatePath('/painel');
  revalidatePath('/painel/configuracoes');
  return {
    ok: true,
    prorated: result.prorated,
    cancelScheduledCleared: result.cancelScheduledCleared,
    message: `Plano alterado para ${plan.name}.`,
  };
}
