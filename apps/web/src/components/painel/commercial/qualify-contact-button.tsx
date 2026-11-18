'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';
import { Gauge } from 'lucide-react';

import { qualifyContactAction, type CommercialFormState } from '@/app/actions/commercial';
import { FormMessage } from '@/components/auth/fields';

/**
 * Botão "Qualificar agora" (detalhe do contato): roda as regras
 * determinísticas + análise da IA sobre as conversas reais e atualiza
 * temperatura/etapa/score. Rate limit por usuário no servidor.
 */
export function QualifyContactButton({ contactId }: { contactId: string }) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<CommercialFormState, FormData>(
    qualifyContactAction,
    {},
  );

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="contactId" value={contactId} />
      <Button type="submit" variant="outline" disabled={isPending}>
        <Gauge data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Qualificando…' : 'Qualificar agora'}
      </Button>
      <FormMessage message={state.message} ok={state.ok} />
    </form>
  );
}
