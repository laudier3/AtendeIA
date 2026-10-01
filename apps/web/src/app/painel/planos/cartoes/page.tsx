import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { buttonVariants } from '@smartatende/ui';
import { ArrowLeft } from 'lucide-react';

import { CardsManager } from '@/components/painel/cards-manager';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { listTenantCards, type TenantCard } from '@/lib/billing/payment-methods';
import { BillingConfigError, getStripe } from '@/lib/billing/stripe';

export const metadata: Metadata = { title: 'Cartões' };

const CARDS_GENERIC_ERROR = 'Não foi possível carregar seus cartões. Tente novamente em instantes.';

/** Data em pt-BR para os badges de status (ex.: "05/10/2026"). */
function formatDateLabel(date: Date | null): string | null {
  if (!date) return null;
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

/**
 * Página de cartões salvos (Fase 11): lista o que a Stripe tem do
 * customer do tenant (bandeira + 4 dígitos + padrão), permite adicionar,
 * remover e definir o padrão — e pagar na hora com o cartão escolhido
 * (antecipa o trial ou quita a fatura pendente). Tudo verificado no
 * SERVIDOR; o client só dispara ações e exibe o resultado honesto.
 */
export default async function CardsPage() {
  const user = await requireTenantSession();

  if (!canManageTenant(user.tenant.role)) {
    return (
      <CardsShell title="Cartões">
        <p className="text-sm text-muted-foreground">
          Seu perfil não tem permissão para gerenciar cartões. Peça para o Dono, Admin ou Gerente.
        </p>
        <BackToPlans />
      </CardsShell>
    );
  }

  const subscription = await prisma.subscription.findUnique({
    where: { tenantId: user.tenant.id },
    select: {
      status: true,
      stripeCustomerId: true,
      trialEndsAt: true,
      plan: { select: { name: true, priceCents: true } },
    },
  });
  // Sem linha de assinatura (ou sem customer Stripe) nunca houve checkout:
  // nada para gerenciar — volta para os planos.
  if (!subscription || !subscription.stripeCustomerId) {
    redirect('/painel#planos');
  }

  const stripe = getStripe();
  if (!stripe) {
    const error = new BillingConfigError();
    return (
      <CardsShell title="Cartões">
        <p className="text-sm text-muted-foreground">{error.message}</p>
        <BackToPlans />
      </CardsShell>
    );
  }

  // Cartões + fatura pendente: degradação honesta — a página nunca quebra
  // por falha externa, mas nunca mostra estado que não existe.
  let cards: TenantCard[] = [];
  let cardsError: string | null = null;
  try {
    cards = await listTenantCards(subscription.stripeCustomerId);
  } catch (error) {
    console.error('[billing] falha ao listar cartões:', error);
    cardsError = error instanceof BillingConfigError ? error.message : CARDS_GENERIC_ERROR;
  }

  let openInvoiceAmountCents: number | null = null;
  if (subscription.status === 'PAST_DUE') {
    try {
      const invoices = await stripe.invoices.list({
        customer: subscription.stripeCustomerId,
        status: 'open',
        limit: 1,
      });
      openInvoiceAmountCents = invoices.data[0]?.amount_due ?? null;
    } catch {
      openInvoiceAmountCents = null;
    }
  }

  return (
    <CardsShell title="Cartões">
      <CardsManager
        cards={cards}
        cardsError={cardsError}
        status={subscription.status}
        trialEndsLabel={formatDateLabel(subscription.trialEndsAt)}
        planName={subscription.plan.name}
        planPriceCents={subscription.plan.priceCents}
        openInvoiceAmountCents={openInvoiceAmountCents}
      />
    </CardsShell>
  );
}

/** Cartão central da página — mesmo layout da página de checkout. */
function CardsShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-xl py-6 sm:py-10">
      <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Cartões salvos com segurança na Stripe, usados nas cobranças automáticas do plano.
      </p>
      <div className="mt-6 space-y-4">{children}</div>
    </div>
  );
}

function BackToPlans() {
  return (
    <Link
      href="/painel#planos"
      className={`${buttonVariants({ variant: 'ghost' })} mt-2 inline-flex`}
    >
      <ArrowLeft data-icon="inline-start" className="size-4" aria-hidden="true" />
      Voltar aos planos
    </Link>
  );
}
