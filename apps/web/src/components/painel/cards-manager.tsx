'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from '@base-ui/react/dialog';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { Badge, Button, cn } from '@smartatende/ui';
import {
  CheckCircle2,
  CircleDashed,
  CreditCard,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';

import { FormMessage } from '@/components/auth/fields';
import { formatPrice } from '@/lib/format';
import type { TenantCard } from '@/lib/billing/payment-methods';

/**
 * Gestão de cartões salvos (Fase 11): lista os cartões do tenant na
 * Stripe (bandeira + 4 dígitos + padrão), define padrão, remove (com
 * confirmação inline) e paga na hora com o cartão escolhido — antecipa o
 * trial ou quita a fatura pendente. Nada aqui decide estado: cada ação
 * passa pelo servidor e a página re-renderiza com o resultado real.
 */

export type CardsManagerProps = {
  cards: TenantCard[];
  cardsError: string | null;
  status: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING';
  trialEndsLabel: string | null;
  planName: string;
  planPriceCents: number;
  openInvoiceAmountCents: number | null;
};

const stripePromise: Promise<Stripe | null> | null = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
  ? loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
  : null;

export function CardsManager({
  cards,
  cardsError,
  status,
  trialEndsLabel,
  planName,
  planPriceCents,
  openInvoiceAmountCents,
}: CardsManagerProps) {
  const router = useRouter();

  const [defaultPendingId, setDefaultPendingId] = useState<string | null>(null);
  const [removeConfirmingId, setRemoveConfirmingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [paySuccess, setPaySuccess] = useState<string | null>(null);

  const busy = defaultPendingId !== null || removingId !== null || payingId !== null;
  const payNowEligible = status === 'TRIALING' || status === 'PAST_DUE';
  const payLabel =
    status === 'TRIALING'
      ? `Antecipar pagamento — ${formatPrice(planPriceCents)}`
      : `Quitar fatura${openInvoiceAmountCents !== null ? ` — ${formatPrice(openInvoiceAmountCents)}` : ''}`;

  async function handleSetDefault(card: TenantCard): Promise<void> {
    setActionError(null);
    setDefaultPendingId(card.id);
    try {
      const response = await fetch(`/api/billing/payment-methods/${card.id}/default`, {
        method: 'PUT',
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        setActionError(payload.error ?? 'Não foi possível definir o cartão padrão.');
        return;
      }
      router.refresh();
    } catch {
      setActionError('Não foi possível definir o cartão padrão. Tente de novo.');
    } finally {
      setDefaultPendingId(null);
    }
  }

  async function handleRemove(card: TenantCard): Promise<void> {
    setActionError(null);
    setRemovingId(card.id);
    try {
      const response = await fetch(`/api/billing/payment-methods/${card.id}`, {
        method: 'DELETE',
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        setActionError(payload.error ?? 'Não foi possível remover o cartão.');
        setRemoveConfirmingId(null);
        return;
      }
      setRemoveConfirmingId(null);
      router.refresh();
    } catch {
      setActionError('Não foi possível remover o cartão. Tente de novo.');
      setRemoveConfirmingId(null);
    } finally {
      setRemovingId(null);
    }
  }

  async function handlePayNow(card: TenantCard): Promise<void> {
    setActionError(null);
    setPaySuccess(null);
    setPayingId(card.id);
    try {
      const response = await fetch('/api/billing/pay-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentMethodId: card.id }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setActionError(payload.error ?? 'O pagamento não foi concluído. Tente novamente.');
        return;
      }
      // A confirmação definitiva vem do webhook (invoice.paid); a página
      // re-renderiza com o status real assim que ela chegar.
      setPaySuccess('Pagamento enviado! A confirmação aparece aqui em instantes.');
      router.refresh();
    } catch {
      setActionError('O pagamento não foi concluído. Tente novamente.');
    } finally {
      setPayingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <StatusStrip
        status={status}
        trialEndsLabel={trialEndsLabel}
        planName={planName}
        planPriceCents={planPriceCents}
        openInvoiceAmountCents={openInvoiceAmountCents}
      />

      {cardsError ? (
        <p
          role="alert"
          className="rounded-lg border border-border/60 px-3 py-2 text-sm text-muted-foreground"
        >
          {cardsError}
        </p>
      ) : cards.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/70 p-6 text-center">
          <CreditCard className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium">Nenhum cartão salvo ainda</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Adicione um cartão para pagar o plano quando quiser.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {cards.map((card) => (
            <li
              key={card.id}
              className="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-card/40 p-4"
            >
              <CreditCard className="size-5 shrink-0 text-primary" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <span className="capitalize">{card.brand}</span>
                  <span aria-hidden="true">••••</span>
                  <span>{card.last4}</span>
                  {card.isDefault && <Badge variant="secondary">Padrão</Badge>}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Vencimento {String(card.expMonth).padStart(2, '0')}/{card.expYear}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {payNowEligible && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handlePayNow(card)}
                    disabled={busy}
                  >
                    {payingId === card.id ? (
                      <Loader2
                        className="animate-spin"
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                    ) : (
                      <CheckCircle2 data-icon="inline-start" aria-hidden="true" />
                    )}
                    {payingId === card.id ? 'Processando…' : payLabel}
                  </Button>
                )}
                {!card.isDefault && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void handleSetDefault(card)}
                    disabled={busy}
                  >
                    {defaultPendingId === card.id ? 'Definindo…' : 'Definir como padrão'}
                  </Button>
                )}
                {removeConfirmingId === card.id ? (
                  <>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => void handleRemove(card)}
                      disabled={removingId !== null}
                    >
                      {removingId === card.id ? 'Removendo…' : 'Sim, remover'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setRemoveConfirmingId(null)}
                      disabled={removingId !== null}
                    >
                      Cancelar
                    </Button>
                  </>
                ) : (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remover cartão ${card.brand} ${card.last4}`}
                    onClick={() => setRemoveConfirmingId(card.id)}
                    disabled={busy}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <FormMessage message={actionError ?? undefined} />
      <FormMessage ok message={paySuccess ?? undefined} />

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
        <p className="text-xs text-muted-foreground">
          Os dados do cartão são processados e guardados com segurança pela Stripe — nunca ficam no
          nosso servidor.
        </p>
        <AddCardDialog onAdded={() => router.refresh()} />
      </div>
    </div>
  );
}

/** Faixa de status da assinatura no topo da página. */
function StatusStrip({
  status,
  trialEndsLabel,
  planName,
  planPriceCents,
  openInvoiceAmountCents,
}: Omit<CardsManagerProps, 'cards' | 'cardsError'>) {
  if (status === 'TRIALING') {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/30 bg-primary/10 p-4">
        <Badge>
          <Sparkles data-icon="inline-start" aria-hidden="true" />
          Teste grátis
        </Badge>
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          Teste grátis ativo{trialEndsLabel ? ` até ${trialEndsLabel}` : ''}. Para antecipar a
          cobrança do plano {planName} ({formatPrice(planPriceCents)}), pague com um dos cartões
          abaixo.
        </p>
      </div>
    );
  }
  if (status === 'PAST_DUE') {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-4">
        <Badge variant="destructive">
          <CircleDashed data-icon="inline-start" aria-hidden="true" />
          Pagamento pendente
        </Badge>
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          Fatura pendente
          {openInvoiceAmountCents !== null ? ` de ${formatPrice(openInvoiceAmountCents)}` : ''}.
          Quite com um dos cartões abaixo — seu acesso continua ativo.
        </p>
      </div>
    );
  }
  if (status === 'ACTIVE') {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-card/40 p-4">
        <Badge variant="secondary">
          <CheckCircle2 data-icon="inline-start" aria-hidden="true" />
          Em dia
        </Badge>
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          As próximas cobranças automáticas usam o cartão padrão.
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-card/40 p-4">
      <Badge variant="outline">Assinatura cancelada</Badge>
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">
        Você ainda pode gerenciar os cartões salvos nesta conta.
      </p>
    </div>
  );
}

/**
 * Dialog "Adicionar cartão": o clientSecret do SetupIntent só é buscado
 * QUANDO o usuário abre o dialog (regra do E2E: nenhuma chamada à Stripe
 * no load da página). O PaymentElement coleta o cartão; o `confirmSetup`
 * valida com a operadora (inclusive CVC) e o servidor finaliza o cadastro.
 */
function AddCardDialog({ onAdded }: { onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [loadingSecret, setLoadingSecret] = useState(false);
  const [secretError, setSecretError] = useState<string | null>(null);

  async function loadSecret(): Promise<void> {
    setLoadingSecret(true);
    setSecretError(null);
    try {
      const response = await fetch('/api/billing/payment-methods/setup-intent', {
        method: 'POST',
      });
      const payload = (await response.json().catch(() => ({}))) as {
        clientSecret?: string;
        error?: string;
      };
      if (!response.ok || !payload.clientSecret) {
        setSecretError(payload.error ?? 'Não foi possível preparar o cadastro do cartão.');
        return;
      }
      setClientSecret(payload.clientSecret);
    } catch {
      setSecretError('Não foi possível preparar o cadastro do cartão. Tente de novo.');
    } finally {
      setLoadingSecret(false);
    }
  }

  function handleOpenChange(next: boolean): void {
    setOpen(next);
    if (next && !clientSecret) {
      void loadSecret();
    }
    // SetupIntents são de uso único: ao fechar (sucesso ou desistência),
    // o próximo open busca um clientSecret novo.
    if (!next) {
      setClientSecret(null);
      setSecretError(null);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Trigger
        render={
          <Button variant="outline">
            <Plus data-icon="inline-start" aria-hidden="true" />
            Adicionar cartão
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(92vw,34rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          <Dialog.Title className="text-lg font-bold tracking-tight">Adicionar cartão</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted-foreground">
            O cartão é validado pela operadora na hora e fica salvo com segurança na Stripe para as
            cobranças do plano.
          </Dialog.Description>

          <div className="mt-5 space-y-4">
            {loadingSecret && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="animate-spin size-4" aria-hidden="true" />
                Preparando o cadastro…
              </p>
            )}
            {!loadingSecret && secretError && (
              <div className="space-y-3">
                <FormMessage message={secretError} />
                <Button variant="outline" onClick={() => void loadSecret()}>
                  Tentar de novo
                </Button>
              </div>
            )}
            {!loadingSecret && !secretError && clientSecret && stripePromise && (
              <Elements stripe={stripePromise} options={{ clientSecret, locale: 'pt-BR' }}>
                <SetupCardForm
                  onDone={() => {
                    setOpen(false);
                    onAdded();
                  }}
                />
              </Elements>
            )}
            {!loadingSecret && !secretError && clientSecret && !stripePromise && (
              <FormMessage message="Integração de pagamento indisponível. Tente novamente em instantes." />
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Traduz os erros de validação do PaymentElement para pt-BR. */
function setupErrorMessage(error: { code?: string }): string {
  switch (error.code) {
    case 'incomplete_number':
    case 'invalid_number':
      return 'Número do cartão inválido. Confira e tente novamente.';
    case 'incomplete_cvc':
    case 'incorrect_cvc':
    case 'invalid_cvc':
      return 'Código de segurança (CVC) incompleto ou incorreto.';
    case 'incomplete_expiry':
    case 'invalid_expiry_month':
    case 'invalid_expiry_year':
    case 'expired_card':
      return 'Validade do cartão incorreta ou vencida.';
    case 'card_declined':
      return 'O cartão foi recusado. Confira os dados ou use outro cartão.';
    default:
      return 'Não foi possível validar o cartão. Confira os dados e tente novamente.';
  }
}

/** Formulário do PaymentElement dentro do dialog. */
function SetupCardForm({ onDone }: { onDone: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirm(): Promise<void> {
    if (!stripe || !elements) return;
    setConfirming(true);
    setError(null);
    try {
      const result = await stripe.confirmSetup({ elements, redirect: 'if_required' });
      if (result.error) {
        setError(setupErrorMessage(result.error));
        return;
      }
      let intent = result.setupIntent;
      // 3DS pode exigir uma segunda passada para apresentar o desafio.
      if (intent.status === 'requires_action') {
        const retried = await stripe.confirmSetup({ elements, redirect: 'if_required' });
        if (retried.error) {
          setError(setupErrorMessage(retried.error));
          return;
        }
        intent = retried.setupIntent;
      }
      if (intent.status !== 'succeeded') {
        setError('Não foi possível validar o cartão. Confira os dados e tente novamente.');
        return;
      }

      const response = await fetch('/api/billing/payment-methods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setupIntentId: intent.id }),
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(payload.error ?? 'Não foi possível salvar o cartão. Tente de novo.');
        return;
      }
      onDone();
    } catch {
      setError('Não foi possível salvar o cartão. Tente de novo.');
    } finally {
      setConfirming(false);
    }
  }

  return (
    <>
      <PaymentElement />
      <FormMessage message={error ?? undefined} />
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          onClick={() => void handleConfirm()}
          disabled={!stripe || confirming}
          className={cn(confirming && 'pointer-events-none')}
        >
          {confirming && (
            <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
          )}
          {confirming ? 'Validando…' : 'Salvar cartão'}
        </Button>
      </div>
    </>
  );
}
