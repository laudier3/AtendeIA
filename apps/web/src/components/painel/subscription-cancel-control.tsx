'use client';

import { useActionState, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { CheckCircle2, CircleDashed, Loader2 } from 'lucide-react';

import { Button, buttonVariants, cn } from '@smartatende/ui';
import { cancelSubscriptionAction, type CancelSubscriptionState } from '@/app/actions/billing';
import type { TenantSubscription } from '@/lib/subscription';

/**
 * Controle de cancelamento da assinatura no card "Plano" de Configurações.
 * Cancelamento no FIM DO PERÍODO (cancel_at_period_end): o acesso continua
 * até o fim do trial/mês pago e nada mais é cobrado — a Stripe envia o
 * `customer.subscription.deleted` só no fim, e o webhook é quem vira o
 * status para CANCELED. Enquanto agendado, dá para desfazer. A autorização
 * real é da server action (sessão + papel + estado no banco).
 */

function formatDate(date: Date | null): string {
  if (!date) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

export function SubscriptionCancelControl({
  subscription,
}: {
  subscription: TenantSubscription | null;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, isPending] = useActionState<CancelSubscriptionState, FormData>(
    cancelSubscriptionAction,
    {},
  );

  // Fecha o dialog quando a action conclui com sucesso — padrão
  // "ajustar estado durante o render" (delete-conversation-button.tsx).
  const [prevState, setPrevState] = useState(state);
  if (state !== prevState) {
    setPrevState(state);
    if (state.ok) setOpen(false);
  }

  // Gate anti-botão-morto: sem id Stripe (demo/seed não inventam IDs) não
  // há o que cancelar. O gate de STATUS fica na página server — este
  // componente não importa libs server-only (o Prisma não entra no bundle).
  if (!subscription || !subscription.stripeSubscriptionId) {
    return null;
  }

  const until = formatDate(
    subscription.status === 'TRIALING' ? subscription.trialEndsAt : subscription.currentPeriodEnd,
  );
  const endLabel = until || 'o fim do período';

  if (subscription.cancelAtPeriodEnd) {
    return (
      <div className="space-y-2 sm:col-span-2">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CircleDashed className="size-3.5 shrink-0" aria-hidden="true" />
          Cancelada no fim do período — acesso até {endLabel}.
        </p>
        <form action={action}>
          <input type="hidden" name="cancel" value="false" />
          <Button type="submit" variant="outline" size="sm" disabled={isPending}>
            {isPending ? (
              <>
                <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                Desfazendo…
              </>
            ) : (
              'Desfazer cancelamento'
            )}
          </Button>
        </form>
        {state.message && !state.ok ? (
          <p className="text-xs text-destructive" role="alert">
            {state.message}
          </p>
        ) : null}
        {state.ok ? (
          <p className="flex items-center gap-1.5 text-xs text-foreground" role="status">
            <CheckCircle2 className="size-3.5 text-primary" aria-hidden="true" />
            Cancelamento agendado. Seu acesso continua até {endLabel} — nada mais será cobrado
            depois disso.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-2 sm:col-span-2">
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          Cancelar assinatura
        </Button>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
          <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
            <Dialog.Title className="text-lg font-bold tracking-tight">
              Cancelar assinatura?
            </Dialog.Title>
            <Dialog.Description className="mt-1.5 text-sm text-muted-foreground">
              {subscription.status === 'TRIALING'
                ? `Seu teste grátis continua até ${endLabel} e nada será cobrado. Ao fim do teste, a assinatura é encerrada sem cobrança.`
                : `Seu acesso continua até ${endLabel}. Depois disso, nada mais será cobrado e o WhatsApp e a IA de atendimento ficam bloqueados. Você pode desfazer o cancelamento a qualquer momento até lá.`}
            </Dialog.Description>
            <form action={action} className="mt-5 space-y-3">
              <input type="hidden" name="cancel" value="true" />
              <div className="flex justify-end gap-2">
                <Dialog.Close
                  className={cn(
                    buttonVariants({ variant: 'outline' }),
                    'pointer-events-auto disabled:pointer-events-none disabled:opacity-50',
                  )}
                  disabled={isPending}
                >
                  Manter assinatura
                </Dialog.Close>
                <Button type="submit" variant="destructive" disabled={isPending}>
                  {isPending ? (
                    <>
                      <Loader2
                        className="animate-spin"
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      Cancelando…
                    </>
                  ) : (
                    'Cancelar no fim do período'
                  )}
                </Button>
              </div>
              {state.message && !state.ok ? (
                <p className="text-right text-xs text-destructive" role="alert">
                  {state.message}
                </p>
              ) : null}
            </form>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      {state.ok ? (
        <p className="flex items-center gap-1.5 text-xs text-foreground" role="status">
          <CheckCircle2 className="size-3.5 text-primary" aria-hidden="true" />
          Cancelamento desfeito. Sua assinatura continua normalmente.
        </p>
      ) : null}
    </div>
  );
}
