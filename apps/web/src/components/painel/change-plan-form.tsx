'use client';

// ─── Troca de plano — Feature 4 ─────────────────────────────────────
// Botão "Mudar para X" no card de um plano diferente do atual (seção
// Planos, com assinatura ativa ou em teste). Confirma num dialog antes
// de chamar a server action: upgrade cobra a diferença proporcional NA
// HORA; downgrade vale a partir do próximo ciclo; em teste grátis nada é
// cobrado agora. A autorização real é da action (sessão + papel + estado
// no banco); aqui só o planCode entra no form.

import { useActionState, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { ArrowRightLeft, CheckCircle2, Loader2 } from 'lucide-react';

import { Button, buttonVariants, cn } from '@smartatende/ui';
import { changePlanAction, type ChangePlanState } from '@/app/actions/billing';
import { formatPrice } from '@/lib/format';

export function ChangePlanForm({
  planCode,
  planName,
  priceCents,
  currentPriceCents,
  trialing,
}: {
  planCode: string;
  planName: string;
  priceCents: number;
  /** Preço do plano ATUAL (decide upgrade × downgrade para o texto). */
  currentPriceCents: number;
  /** Em teste grátis: nada é cobrado na hora, em qualquer direção. */
  trialing: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [state, action, isPending] = useActionState<ChangePlanState, FormData>(
    changePlanAction,
    {},
  );

  // Fecha o dialog quando a action conclui com sucesso — padrão
  // "ajustar estado durante o render" (delete-conversation-button.tsx).
  const [prevState, setPrevState] = useState(state);
  if (state !== prevState) {
    setPrevState(state);
    if (state.ok) setOpen(false);
  }

  const upgrade = priceCents > currentPriceCents;
  const prorationText = trialing
    ? 'Você está no teste grátis: nada é cobrado agora — a primeira cobrança do novo plano acontece ao fim do teste.'
    : upgrade
      ? `A diferença proporcional (${formatPrice(priceCents - currentPriceCents)} pelos dias restantes do ciclo) é cobrada na hora e o novo plano libera imediatamente.`
      : 'Nada é cobrado agora: o plano atual vale até o fim do período pago e o novo preço começa na próxima cobrança.';

  return (
    <div className="space-y-2">
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Button type="button" className="w-full" onClick={() => setOpen(true)}>
          Mudar para {planName}
        </Button>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
          <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
            <Dialog.Title className="text-lg font-bold tracking-tight">
              Mudar para {planName}?
            </Dialog.Title>
            <Dialog.Description className="mt-1.5 space-y-2 text-sm text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <ArrowRightLeft className="size-4 shrink-0" aria-hidden="true" />
                Sua assinatura continua — só o plano (e os limites) mudam.
              </span>
              <span className="block">{prorationText}</span>
            </Dialog.Description>
            <form action={action} className="mt-5 space-y-3">
              <input type="hidden" name="planCode" value={planCode} />
              <div className="flex justify-end gap-2">
                <Dialog.Close
                  className={cn(
                    buttonVariants({ variant: 'outline' }),
                    'pointer-events-auto disabled:pointer-events-none disabled:opacity-50',
                  )}
                  disabled={isPending}
                >
                  Manter plano atual
                </Dialog.Close>
                <Button type="submit" disabled={isPending}>
                  {isPending ? (
                    <>
                      <Loader2
                        className="animate-spin"
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      Alterando…
                    </>
                  ) : (
                    'Confirmar mudança'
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
          <CheckCircle2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          {state.message ?? 'Plano alterado.'}
          {state.cancelScheduledCleared ? ' O cancelamento agendado foi desfeito.' : null}
        </p>
      ) : null}
    </div>
  );
}
