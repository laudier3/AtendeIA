'use client';

import { useActionState, useState } from 'react';
import { useRouter } from 'next/navigation';
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { Button } from '@smartatende/ui';
import { Lock, X } from 'lucide-react';

import { subscribeAction, type BillingState } from '@/app/actions/billing';
import { FormMessage } from '@/components/auth/fields';

/**
 * Botão "Assinar" com checkout EMBUTIDO (Fase 10): o pagamento acontece
 * num iframe da Stripe dentro de um overlay da própria página — o cliente
 * nunca sai do site. A action cria a sessão no SERVIDOR e devolve o
 * client_secret; sem NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY o servidor
 * responde o erro honesto (spec §40). Trial de 15 dias + cartão
 * obrigatório vêm da própria sessão (decidido no servidor).
 */

// Chave pública por definição (inlineda no bundle, nunca secreta). Sem
// chave o overlay nem é alcançado: a action devolve o erro antes.
const stripePromise: Promise<Stripe | null> | null = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
  ? loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
  : null;

export function SubscribeButton({
  planCode,
  planName,
  className,
}: {
  planCode: string;
  planName: string;
  className?: string;
}) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<BillingState, FormData>(subscribeAction, {});
  const [open, setOpen] = useState(false);

  // A action devolveu uma sessão de checkout → abre o overlay com o iframe.
  // Ajuste de estado durante o render (padrão do React para sincronizar com
  // prop/estado externo): compara com o secret anterior e não faz loop.
  const [lastSecret, setLastSecret] = useState<string>();
  if (state.clientSecret && state.clientSecret !== lastSecret) {
    setLastSecret(state.clientSecret);
    setOpen(true);
  }

  return (
    <>
      <form action={action} className="space-y-2 pt-1">
        <input type="hidden" name="planCode" value={planCode} />
        <Button type="submit" className={className} disabled={isPending}>
          {isPending ? 'Preparando pagamento…' : `Assinar ${planName}`}
        </Button>
        <FormMessage message={state.message} />
      </form>

      {open && state.clientSecret && stripePromise ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Pagamento do plano ${planName}`}
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
        >
          {/* Backdrop puro (sem focus trap do base-ui): o iframe da Stripe
              precisa receber teclado direto para o número do cartão. */}
          <button
            type="button"
            aria-label="Fechar pagamento"
            className="absolute inset-0 cursor-default bg-black/70 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          />
          <div className="relative max-h-[92vh] w-[min(94vw,40rem)] overflow-y-auto rounded-2xl border border-border/70 bg-background p-5 shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold tracking-tight">Assinar {planName}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  15 dias grátis. O cartão de crédito é cobrado automaticamente após o teste —
                  cancele quando quiser.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                className="size-9 shrink-0 p-0"
                onClick={() => setOpen(false)}
                aria-label="Fechar pagamento"
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>

            <div className="mt-4 rounded-xl border border-border/60 bg-card/40 p-3 sm:p-4">
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                Pagamento seguro processado pela Stripe — você não sai desta página.
              </p>
            </div>

            <div className="mt-4">
              {/* Altura explícita: o iframe do Embedded Checkout preenche
                  o container (height 100%) — sem altura o formulário de
                  cartão renderiza com 0px e só o texto aparece. */}
              <EmbeddedCheckoutProvider
                stripe={stripePromise}
                options={{
                  clientSecret: state.clientSecret,
                  onComplete: () => {
                    setOpen(false);
                    router.push('/painel?checkout=ok');
                    router.refresh();
                  },
                }}
              >
                <div className="h-[480px]">
                  <EmbeddedCheckout />
                </div>
              </EmbeddedCheckoutProvider>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
