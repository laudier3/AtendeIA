'use client';

import { useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from '@base-ui/react/dialog';
import { Button, cn } from '@smartatende/ui';
import { Sparkles } from 'lucide-react';

import { dismissPlansModalAction, subscribeAction, type BillingState } from '@/app/actions/billing';
import { FormMessage } from '@/components/auth/fields';
import { formatPrice } from '@/lib/format';
import type { PlanSummary } from '@/lib/subscription';
import { LIMIT_LABELS } from './labels';

/**
 * Modal de planos exibido a cada login enquanto o tenant não tiver plano
 * assinado (Fase 3). Montado pelo layout do painel (decisão no SERVIDOR);
 * aqui é só a apresentação. Qualquer fechamento (Esc, backdrop, "Agora
 * não") grava o cookie de dismiss e refresca — o modal some até o próximo
 * login. Os planos são REAIS do banco e o assinar redireciona para o
 * checkout real da Stripe (spec §40: nada de botão morto).
 */

function planFeatureList(plan: PlanSummary) {
  return Object.entries(plan.limits)
    .filter(([key]) => LIMIT_LABELS[key] !== undefined)
    .map(([key, value]) => ({ label: LIMIT_LABELS[key], value }));
}

export function PlansModal({
  plans,
  canSubscribe,
  tenantName,
}: {
  plans: PlanSummary[];
  canSubscribe: boolean;
  tenantName: string;
}) {
  const router = useRouter();
  const [state, subscribe, isPending] = useActionState<BillingState, FormData>(subscribeAction, {});

  function handleOpenChange(open: boolean) {
    if (!open) {
      // Esc, backdrop ou "Agora não": grava o dismiss e deixa o servidor
      // re-renderizar o layout sem o modal.
      void dismissPlansModalAction().then(() => router.refresh());
    }
  }

  return (
    <Dialog.Root defaultOpen onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,44rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-xl font-bold tracking-tight">
                Ative um plano para continuar
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-sm text-muted-foreground">
                A {tenantName} ainda não tem um plano assinado. Assine para desbloquear a integração
                com o WhatsApp e a IA de atendimento.
              </Dialog.Description>
            </div>
            <span
              aria-hidden="true"
              className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20"
            >
              <Sparkles className="size-5" />
            </span>
          </div>

          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            {plans.map((plan) => (
              <div
                key={plan.code}
                className="flex flex-col rounded-xl border border-border/60 bg-card/60 p-4"
              >
                <p className="text-sm font-semibold tracking-tight">{plan.name}</p>
                <p className="mt-1 flex items-baseline gap-1">
                  <span className="text-xl font-bold tracking-tight">
                    {formatPrice(plan.priceCents)}
                  </span>
                  <span className="text-xs text-muted-foreground">/mês</span>
                </p>
                <ul className="mt-3 flex-1 space-y-1.5 text-xs text-muted-foreground">
                  {planFeatureList(plan).map(({ label, value }) => (
                    <li key={label} className="flex items-center justify-between gap-3">
                      {label}
                      <strong className="font-semibold text-foreground">
                        {value.toLocaleString('pt-BR')}
                      </strong>
                    </li>
                  ))}
                </ul>
                {canSubscribe ? (
                  <form action={subscribe} className="mt-4">
                    <input type="hidden" name="planCode" value={plan.code} />
                    <Button type="submit" className="w-full" disabled={isPending}>
                      Assinar {plan.name}
                    </Button>
                  </form>
                ) : (
                  <p className="mt-4 text-xs text-muted-foreground">
                    Peça para o Dono, Admin ou Gerente assinar.
                  </p>
                )}
              </div>
            ))}
          </div>

          <FormMessage message={state.message} />

          <div className="mt-5 flex items-center justify-end gap-3">
            <Dialog.Close
              className={cn(
                'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-sm font-medium whitespace-nowrap transition-all outline-none',
                'hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
              )}
            >
              Agora não
            </Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
