'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { subscribePlanSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import { BillingConfigError, createCheckoutSession } from '@/lib/billing/stripe';
import { setPlansModalDismissed } from '@/lib/plan-modal';
import { ACTIVE_SUBSCRIPTION_STATUSES, getSubscriptionForTenant } from '@/lib/subscription';

/**
 * Server Actions de cobrança (Fase 3). O preço NUNCA vem do client —
 * só o planCode (validado por Zod); preço, moeda e limites são lidos
 * do banco no servidor (§34). O checkout é real (Stripe) e o
 * `redirect()` acontece FORA de try/catch (contrato do Next 16).
 */

export type BillingState = { message?: string };

const GENERIC_CHECKOUT_ERROR = 'Não foi possível iniciar o checkout. Tente novamente em instantes.';

/**
 * Assinar um plano: valida sessão/permissão → plano no banco → checkout
 * na Stripe → auditoria → dismiss do modal → redirect para a Stripe.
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
  if (!plan) return { message: 'Plano não encontrado.' };

  const current = await getSubscriptionForTenant(user.tenant.id);
  if (
    current &&
    ACTIVE_SUBSCRIPTION_STATUSES.includes(current.status) &&
    current.plan.code === plan.code
  ) {
    return { message: 'Você já é assinante deste plano.' };
  }

  let checkoutUrl: string;
  try {
    checkoutUrl = await createCheckoutSession({
      tenantId: user.tenant.id,
      userEmail: user.email,
      planId: plan.id,
      planCode: plan.code,
    });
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

  redirect(checkoutUrl);
}

/** "Agora não" do modal de planos: dismiss por cookie + refresh do painel. */
export async function dismissPlansModalAction(): Promise<void> {
  await setPlansModalDismissed();
  revalidatePath('/painel', 'layout');
}
