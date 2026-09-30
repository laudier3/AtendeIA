'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';
import { Sparkles } from 'lucide-react';

import { generateContactProfileAction, type ContactFormState } from '@/app/actions/contacts';
import { FormMessage } from '@/components/auth/fields';

/**
 * Botão "Gerar perfil com IA" (detalhe do contato): resume as conversas
 * do cliente (interesses, intenção) com o mesmo motor de IA do
 * atendimento. Rate limit por contato no servidor.
 */
export function GenerateProfileButton({ contactId }: { contactId: string }) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<ContactFormState, FormData>(
    generateContactProfileAction,
    {},
  );

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="contactId" value={contactId} />
      <Button type="submit" variant="outline" disabled={isPending}>
        <Sparkles data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Gerando perfil…' : 'Gerar perfil com IA'}
      </Button>
      <FormMessage message={state.message} ok={state.ok} />
    </form>
  );
}
