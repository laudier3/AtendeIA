import type { ReactNode } from 'react';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  cn,
} from '@smartatende/ui';
import { CheckCircle2, CircleDashed, Sparkles } from 'lucide-react';

import { canManageTenant } from '@/lib/analytics';
import type { SessionUser } from '@/lib/auth';
import { formatPrice } from '@/lib/format';
import { getBillingOverview } from '@/lib/subscription';
import { ChangePlanForm } from './change-plan-form';
import { LIMIT_LABELS } from './labels';
import { SubscribePlanForm } from './subscribe-plan-form';

/**
 * Seção "Planos" do painel (Fase 3): planos REAIS do banco (spec §34 —
 * preço nunca no frontend), status real da assinatura (spec §13 — vem
 * do webhook da Stripe, não do client) e CTA de assinar apenas quando
 * o tenant não tem assinatura ativa. Papéis sem permissão veem o botão
 * desabilitado com aviso — a action revalida tudo no servidor.
 */

type CheckoutBanner = 'ok' | 'cancelado' | null;

function formatDate(date: Date | null): string {
  if (!date) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

function SubscriptionStatusBadge({
  overview,
}: {
  overview: NonNullable<Awaited<ReturnType<typeof getBillingOverview>>>;
}) {
  const cancelScheduled = overview.subscription?.cancelAtPeriodEnd === true;
  const withCancelNote = (badge: ReactNode) =>
    cancelScheduled ? (
      <span className="flex items-center gap-2">
        {badge}
        <Badge variant="secondary">
          <CircleDashed data-icon="inline-start" className="size-3" aria-hidden="true" />
          Cancela no fim do período
        </Badge>
      </span>
    ) : (
      badge
    );

  if (overview.subscription?.status === 'ACTIVE') {
    const until = formatDate(overview.subscription.currentPeriodEnd);
    return withCancelNote(
      <Badge className="bg-primary/15 text-primary ring-1 ring-primary/25">
        <CheckCircle2 data-icon="inline-start" className="size-3" aria-hidden="true" />
        {until ? `Assinatura ativa até ${until}` : 'Assinatura ativa'}
      </Badge>,
    );
  }
  if (overview.subscription?.status === 'TRIALING') {
    const until = formatDate(overview.subscription.trialEndsAt);
    return withCancelNote(
      <Badge className="bg-primary/15 text-primary ring-1 ring-primary/25">
        <Sparkles data-icon="inline-start" className="size-3" aria-hidden="true" />
        {until ? `Teste grátis ativo até ${until}` : 'Teste grátis ativo'}
      </Badge>,
    );
  }
  if (overview.subscription?.status === 'PAST_DUE') {
    return withCancelNote(
      <Badge variant="secondary">
        <CircleDashed data-icon="inline-start" className="size-3" aria-hidden="true" />
        Pagamento pendente — acesso mantido
      </Badge>,
    );
  }
  return (
    <Badge variant="secondary">
      <CircleDashed data-icon="inline-start" className="size-3" aria-hidden="true" />
      Sem assinatura ativa
    </Badge>
  );
}

export function CheckoutBanner({ status }: { status: CheckoutBanner }) {
  if (!status) return null;
  return (
    <div
      className="rounded-xl border border-primary/30 bg-primary/10 px-4 py-3 text-sm text-foreground"
      role="status"
    >
      {status === 'ok' ? (
        <>
          <strong className="font-semibold">Checkout concluído!</strong> A Stripe confirma sua
          assinatura em instantes — o status acima atualiza sozinho.
        </>
      ) : (
        <>
          <strong className="font-semibold">Checkout cancelado.</strong> Sua assinatura não foi
          alterada — você pode assinar quando quiser.
        </>
      )}
    </div>
  );
}

export async function PlansSection({
  user,
  checkoutStatus,
}: {
  user: SessionUser;
  checkoutStatus: CheckoutBanner;
}) {
  const overview = await getBillingOverview(user.tenant.id);
  if (!overview) return null;

  const canSubscribe = canManageTenant(user.tenant.role);
  const hasActive = overview.hasActiveSubscription;

  return (
    <section id="planos" aria-label="Planos" className="scroll-mt-20 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Planos</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Escolha o plano da {user.tenant.name} e ative o WhatsApp e a IA de atendimento.
          </p>
          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Sparkles
              className="size-3.5 shrink-0 text-fuchsia-600 dark:text-fuchsia-400"
              aria-hidden="true"
            />
            Pagamento mensal no cartão — a primeira cobrança acontece após os 7 dias grátis.
          </p>
        </div>
        <SubscriptionStatusBadge overview={overview} />
      </div>

      <CheckoutBanner status={checkoutStatus} />

      {/* Mobile: carrossel com snap (cada card ocupa ~78% da tela e o
          próximo fica à mostra — todos os planos acessíveis deslizando);
          md+: grid de 3 colunas, layout desktop inalterado. O overflow-x
          é CONTIDO (o documento não rola na horizontal — spec de mobile). */}
      <div className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:mx-0 md:grid md:grid-cols-3 md:gap-4 md:overflow-visible md:px-0 md:pb-0 [&::-webkit-scrollbar]:hidden">
        {overview.plans.map((plan) => {
          const isCurrent = hasActive && overview.subscription?.plan.code === plan.code;
          // Sem assinatura (ou cancelada): checkout de assinatura nova.
          // Com assinatura ativa/trial em OUTRO plano: troca na MESMA
          // subscription (Feature 4) — nunca um segundo checkout.
          const showSubscribe = !hasActive;
          const showChange = hasActive && !isCurrent;
          const trialing = overview.subscription?.status === 'TRIALING';
          const limits = Object.entries(plan.limits)
            .filter(([key]) => LIMIT_LABELS[key] !== undefined)
            .map(([key, value]) => ({ label: LIMIT_LABELS[key], value }));

          return (
            <Card
              key={plan.code}
              className={cn(
                'w-[78vw] max-w-[21rem] shrink-0 snap-start md:w-auto md:max-w-none',
                isCurrent
                  ? 'border-primary/40 bg-card/60 shadow-[0_0_40px_-18px_var(--color-primary)]'
                  : 'border-border/60 bg-card/60',
              )}
            >
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-lg">{plan.name}</CardTitle>
                  {isCurrent ? (
                    <Badge className="bg-primary/15 text-primary ring-1 ring-primary/25">
                      <Sparkles data-icon="inline-start" className="size-3" aria-hidden="true" />
                      Plano atual
                    </Badge>
                  ) : null}
                </div>
                <CardDescription className="flex items-baseline gap-1">
                  <span className="text-2xl font-bold tracking-tight text-foreground">
                    {formatPrice(plan.priceCents)}
                  </span>
                  <span className="text-sm text-muted-foreground">/mês</span>
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <ul className="space-y-2 text-sm text-muted-foreground">
                  {limits.map(({ label, value }) => (
                    <li key={label} className="flex items-center justify-between gap-4">
                      {label}
                      <strong className="font-semibold text-foreground">
                        {value.toLocaleString('pt-BR')}
                      </strong>
                    </li>
                  ))}
                </ul>

                {showSubscribe ? (
                  canSubscribe ? (
                    <SubscribePlanForm planCode={plan.code} planName={plan.name} />
                  ) : (
                    <p className="pt-1 text-xs text-muted-foreground">
                      Apenas Dono, Admin e Gerente podem assinar planos.
                    </p>
                  )
                ) : showChange ? (
                  canSubscribe ? (
                    <ChangePlanForm
                      planCode={plan.code}
                      planName={plan.name}
                      priceCents={plan.priceCents}
                      currentPriceCents={overview.currentPlan.priceCents}
                      trialing={trialing}
                    />
                  ) : (
                    <p className="pt-1 text-xs text-muted-foreground">
                      Apenas Dono, Admin e Gerente podem trocar de plano.
                    </p>
                  )
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
