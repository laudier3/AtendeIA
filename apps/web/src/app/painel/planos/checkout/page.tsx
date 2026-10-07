import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { buttonVariants } from '@smartatende/ui';
import { ArrowLeft, ShieldCheck } from 'lucide-react';

import { CheckoutClient } from '@/components/painel/checkout-client';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { formatPrice } from '@/lib/format';
import { ACTIVE_SUBSCRIPTION_STATUSES, getSubscriptionForTenant } from '@/lib/subscription';

export const metadata: Metadata = { title: 'Checkout' };

type SearchParams = Promise<{ plano?: string | string[] }>;

/**
 * PÁGINA dedicada de checkout (Fase 10): o botão "Assinar" dos planos e
 * do modal navega para cá. O plano vem do ?plano=CODE (validado contra o
 * banco — preço sempre do servidor, nunca do client) e o pagamento
 * acontece no iframe embutido da Stripe sem sair do site. Estados
 * impossíveis (já assina, trial em andamento, sem permissão) mostram a
 * explicação honesta com caminho de volta em vez de um checkout novo.
 */
export default async function CheckoutPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireTenantSession();
  const params = await searchParams;
  const rawPlan = Array.isArray(params.plano) ? params.plano[0] : params.plano;
  const planCode = (rawPlan ?? '').trim().slice(0, 40);
  const plan = planCode ? await prisma.plan.findUnique({ where: { code: planCode } }) : null;
  // Plano inexistente OU desativado no admin não tem checkout (404 —
  // a URL direta não contorna o catálogo).
  if (!plan || !plan.active) notFound();

  if (!canManageTenant(user.tenant.role)) {
    return (
      <CheckoutShell title={plan.name}>
        <p className="text-sm text-muted-foreground">
          Seu perfil não tem permissão para assinar planos. Peça para o Dono, Admin ou Gerente.
        </p>
        <BackToPlans />
      </CheckoutShell>
    );
  }

  const current = await getSubscriptionForTenant(user.tenant.id);
  if (
    current &&
    ACTIVE_SUBSCRIPTION_STATUSES.includes(current.status) &&
    current.plan.code === plan.code
  ) {
    return (
      <CheckoutShell title={plan.name}>
        <p className="text-sm text-muted-foreground">Você já é assinante deste plano.</p>
        <BackToPlans />
      </CheckoutShell>
    );
  }
  if (current && current.status === 'TRIALING') {
    return (
      <CheckoutShell title={plan.name}>
        <p className="text-sm text-muted-foreground">
          Você já está no teste grátis deste plano. O pagamento começa automaticamente ao fim dos 7
          dias.
        </p>
        <BackToPlans />
      </CheckoutShell>
    );
  }

  return (
    <CheckoutShell title={plan.name}>
      <div className="rounded-xl border border-border/60 bg-card/40 p-4">
        <p className="flex items-baseline gap-1">
          <span className="text-2xl font-bold tracking-tight">{formatPrice(plan.priceCents)}</span>
          <span className="text-sm text-muted-foreground">/mês</span>
        </p>
        <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <ShieldCheck className="size-3.5 shrink-0 text-primary" aria-hidden="true" />7 dias grátis
          — você cadastra o cartão agora (sem cobrança imediata) e a primeira mensalidade é cobrada
          automaticamente ao fim do teste.
        </p>
        <p className="mt-1.5 text-xs text-muted-foreground">
          Cartões salvos (página{' '}
          <Link
            href="/painel/planos/cartoes"
            className="underline underline-offset-2 hover:text-foreground"
          >
            Cartões
          </Link>
          ) aparecem para seleção no formulário abaixo; um cartão novo fica salvo automaticamente.
        </p>
      </div>
      <CheckoutClient
        planCode={plan.code}
        planName={plan.name}
        priceLabel={formatPrice(plan.priceCents)}
      />
    </CheckoutShell>
  );
}

/** Cartão central da página — layout único para todos os estados. */
function CheckoutShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-xl py-6 sm:py-10">
      <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Assinar {title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Você está a um passo de liberar o plano — comece agora com 7 dias grátis.
      </p>
      <div className="mt-6 space-y-4">{children}</div>
      <BackToPlans />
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
