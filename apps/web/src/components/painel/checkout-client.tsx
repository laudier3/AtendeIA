'use client';

import { useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { EmbeddedCheckout, EmbeddedCheckoutProvider } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { Button } from '@smartatende/ui';
import { Lock } from 'lucide-react';

import { subscribeAction, type BillingState } from '@/app/actions/billing';
import { FormMessage } from '@/components/auth/fields';

/**
 * Pagamento da PÁGINA de checkout (Fase 10): a action cria a sessão no
 * SERVIDOR (preço e plano nunca vêm do client) e devolve o client_secret;
 * com ele o iframe embutido da Stripe renderiza no lugar do botão. Ao
 * concluir o cadastro do cartão (trial de 15 dias — nada é cobrado agora,
 * a 1ª mensalidade vem automaticamente no fim do teste) o cliente vai para
 * a tela de agradecimento, que redireciona à integração do WhatsApp. Sem
 * NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY o servidor responde o erro honesto
 * (spec §40) antes de o iframe existir.
 */

// Chave pública por definição (inlineda no bundle, nunca secreta). Sem
// chave o formulário nem renderiza: a action devolve o erro antes.
const stripePromise: Promise<Stripe | null> | null = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
  ? loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
  : null;

export function CheckoutClient({
  planCode,
  planName,
  priceLabel,
}: {
  planCode: string;
  planName: string;
  priceLabel: string;
}) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<BillingState, FormData>(subscribeAction, {});

  if (state.clientSecret && stripePromise) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-border/60 bg-card/40 p-3 sm:p-4">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Lock className="size-3.5 shrink-0" aria-hidden="true" />
            Pagamento seguro processado pela Stripe — você não sai desta página.
          </p>
        </div>

        {/* Altura explícita: o iframe do Embedded Checkout preenche o
            container (height 100%) — sem altura o formulário de cartão
            renderiza com 0px e só o texto aparece. */}
        <EmbeddedCheckoutProvider
          stripe={stripePromise}
          options={{
            clientSecret: state.clientSecret,
            onComplete: () => {
              // Página de agradecimento → redireciona à integração WhatsApp.
              router.push(`/painel/planos/checkout/sucesso?plano=${encodeURIComponent(planCode)}`);
            },
          }}
        >
          <div className="h-[520px]">
            <EmbeddedCheckout />
          </div>
        </EmbeddedCheckoutProvider>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="planCode" value={planCode} />
      <Button type="submit" size="lg" className="w-full" disabled={isPending}>
        {isPending ? 'Preparando checkout…' : `Assinar ${planName} — ${priceLabel}/mês`}
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        15 dias grátis — o cartão é cadastrado agora (sem cobrança) e a mensalidade é cobrada
        automaticamente ao fim do teste. Cancele quando quiser.
      </p>
      <FormMessage message={state.message} />
    </form>
  );
}
