'use client';

import { useActionState } from 'react';
import { Button } from '@smartatende/ui';
import { Trash2 } from 'lucide-react';

import {
  deleteWhatsAppConnectionAction,
  type WhatsAppConnectionState,
} from '@/app/actions/whatsapp';

/**
 * Botão "excluir conexão" (Fase 3). Componente client porque o form de um
 * server component não pode receber uma função local como `action` — a
 * action real precisa ser usada via useActionState. O erro honesto fica
 * em sr-only (a lista some do estado quando a exclusão funciona).
 */
export function DeleteConnectionButton({
  connectionId,
  phoneNumberId,
}: {
  connectionId: string;
  phoneNumberId: string;
}) {
  const [state, action, isPending] = useActionState<WhatsAppConnectionState, FormData>(
    deleteWhatsAppConnectionAction,
    {},
  );

  return (
    <form action={action}>
      <input type="hidden" name="connectionId" value={connectionId} />
      <Button
        type="submit"
        variant="destructive"
        size="icon-sm"
        disabled={isPending}
        aria-label={`Excluir conexão do número ${phoneNumberId}`}
      >
        <Trash2 className="size-4" aria-hidden="true" />
      </Button>
      {state.message ? (
        <p className="sr-only" role="status">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
