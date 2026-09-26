'use client';

import { useActionState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { cancelAppointmentAction, type AppointmentCancelState } from '@/app/actions/agenda';

/**
 * Botão de cancelar agendamento: a action apaga a linha, a notificação do
 * sino e libera o horário — o revalidatePath remove a linha desta lista.
 * Feedback de sucesso é a linha sumir; erro aparece no próprio botão.
 */
export function CancelAppointmentButton({ appointmentId }: { appointmentId: string }) {
  const [state, action, isPending] = useActionState<AppointmentCancelState, FormData>(
    cancelAppointmentAction,
    {},
  );

  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        disabled={isPending}
        aria-label="Cancelar agendamento"
      >
        {isPending ? (
          <>
            <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
            Cancelando…
          </>
        ) : (
          <>
            <Trash2
              className="size-3.5 text-destructive"
              data-icon="inline-start"
              aria-hidden="true"
            />
            Cancelar
          </>
        )}
      </Button>
      {state.message && !state.ok ? (
        <p className="text-xs text-destructive" role="alert">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
