import type { Metadata } from 'next';
import Link from 'next/link';
import { prisma } from '@smartatende/database';
import { buttonVariants } from '@smartatende/ui';
import { CheckCircle2, CreditCard, MessageCircle } from 'lucide-react';

import { SuccessRedirect } from '@/components/painel/success-redirect';
import { requireTenantSession } from '@/lib/analytics';
import { getStripe } from '@/lib/billing/stripe';

export const metadata: Metadata = { title: 'Pagamento realizado' };

type SearchParams = Promise<{ plano?: string | string[] }>;

/**
 * Tela de agradecimento pós-pagamento (Fase 10): chega via onComplete do
 * checkout embutido (ou return_url da Stripe). Mostra a confirmação, o
 * cartão salvo (bandeira + 4 dígitos, best-effort direto da Stripe — o
 * cartão é guardado automaticamente pela assinatura para as cobranças) e
 * redireciona sozinha para a integração do WhatsApp após a contagem.
 */
export default async function CheckoutSuccessPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const user = await requireTenantSession();
  const params = await searchParams;
  const rawPlan = Array.isArray(params.plano) ? params.plano[0] : params.plano;
  const planCode = (rawPlan ?? '').trim().slice(0, 40);
  const plan = planCode ? await prisma.plan.findUnique({ where: { code: planCode } }) : null;

  // Cartão salvo (best-effort): a Stripe guarda o cartão do cliente para
  // as cobranças automáticas da assinatura; aqui só exibimos a bandeira e
  // os 4 últimos dígitos. Qualquer falha cai no texto genérico — a tela
  // de agradecimento nunca quebra por causa disso.
  let cardLabel: string | null = null;
  try {
    // stripeCustomerId fica na linha Subscription (guardada ANTES do
    // checkout — ver lib/billing/stripe.ts); o cartão é listado da Stripe.
    const subscription = await prisma.subscription.findUnique({
      where: { tenantId: user.tenant.id },
      select: { stripeCustomerId: true },
    });
    const stripe = getStripe();
    if (subscription?.stripeCustomerId && stripe) {
      const methods = await stripe.paymentMethods.list({
        customer: subscription.stripeCustomerId,
        type: 'card',
        limit: 1,
      });
      const card = methods.data[0]?.card;
      if (card?.brand && card.last4) cardLabel = `${card.brand} •••• ${card.last4}`;
    }
  } catch {
    cardLabel = null;
  }

  return (
    <div className="mx-auto w-full max-w-xl py-10 text-center sm:py-16">
      <CheckCircle2 className="mx-auto size-14 text-primary" aria-hidden="true" />
      <h1 className="mt-4 text-2xl font-bold tracking-tight">Pagamento realizado!</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Obrigado pela compra{plan ? ` do plano ${plan.name}` : ''}. Em instantes seu acesso é
        liberado automaticamente.
      </p>

      <div className="mt-6 rounded-xl border border-border/60 bg-card/40 p-4 text-left">
        <p className="flex items-center gap-2 text-sm">
          <CreditCard className="size-4 shrink-0 text-primary" aria-hidden="true" />
          {cardLabel ? (
            <span>
              Seu cartão <strong className="font-semibold">{cardLabel}</strong> ficou salvo com
              segurança e será usado nas cobranças automáticas do plano.
            </span>
          ) : (
            <span>
              Seu cartão ficou salvo com segurança na Stripe e será usado nas cobranças automáticas
              do plano.
            </span>
          )}
        </p>
      </div>

      <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
        <Link href="/painel/integracoes" className={buttonVariants({ size: 'lg' })}>
          <MessageCircle data-icon="inline-start" className="size-4" aria-hidden="true" />
          Integrar WhatsApp agora
        </Link>
        <Link href="/painel" className={buttonVariants({ variant: 'outline', size: 'lg' })}>
          Ir para o painel
        </Link>
      </div>

      <SuccessRedirect target="/painel/integracoes" seconds={6} />
    </div>
  );
}
