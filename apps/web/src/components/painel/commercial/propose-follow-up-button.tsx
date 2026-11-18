'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';
import { Bot } from 'lucide-react';

import { proposeFollowUpAction, type CommercialFormState } from '@/app/actions/commercial';
import { FormMessage } from '@/components/auth/fields';

/**
 * Botão "Propor acompanhamento" (detalhe do contato): a IA prepara uma
 * mensagem de follow-up contextual (DRAFT) que o dono aprova antes de
 * qualquer envio — nível assistido, padrão da autonomia.
 */
export function ProposeFollowUpButton({ contactId }: { contactId: string }) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<CommercialFormState, FormData>(
    proposeFollowUpAction,
    {},
  );

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="contactId" value={contactId} />
      <Button type="submit" variant="outline" disabled={isPending}>
        <Bot data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Preparando mensagem…' : 'Propor acompanhamento'}
      </Button>
      <FormMessage message={state.message} ok={state.ok} />
    </form>
  );
}
