'use client';

import { useActionState } from 'react';
import { Button } from '@smartatende/ui';

import { subscribeAction, type BillingState } from '@/app/actions/billing';
import { FormMessage } from '@/components/auth/fields';

/**
 * Botão "Assinar" da seção de planos (Fase 3). A mesma action do modal,
 * mas em um componente client para o erro honesto aparecer (Stripe sem
 * chave, checkout indisponível etc.) — um form puro de server component
 * descartaria a mensagem. Nunca inventa sucesso: sem STRIPE_SECRET_KEY o
 * checkout responde o erro real do servidor (spec §40).
 */
export function SubscribePlanForm({ planCode, planName }: { planCode: string; planName: string }) {
  const [state, action, isPending] = useActionState<BillingState, FormData>(subscribeAction, {});

  return (
    <form action={action} className="space-y-2 pt-1">
      <input type="hidden" name="planCode" value={planCode} />
      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? 'Redirecionando…' : `Assinar ${planName}`}
      </Button>
      <FormMessage message={state.message} />
    </form>
  );
}
