'use client';

import { useActionState } from 'react';
import { Loader2, RotateCcw } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { resumeHumanActiveAction, type ResumeHumanActiveState } from '@/app/actions/messages';

/**
 * "Devolver para a IA" — aparece no cabeçalho da conversa em HUMAN_ACTIVE
 * (atendimento humano em curso). Transição controlada pelo HUMANO do
 * painel sem esperar os 60 minutos (spec §16); a autorização real é da
 * server action (sessão + tenant no where do updateMany). Idempotente:
 * clicar de novo apenas informa que a conversa já não está mais em
 * atendimento humano.
 */
export function ResumeHumanActiveButton({ conversationId }: { conversationId: string }) {
  const [state, action, isPending] = useActionState<ResumeHumanActiveState, FormData>(
    resumeHumanActiveAction,
    {},
  );

  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="conversationId" value={conversationId} />
      <Button type="submit" variant="outline" size="sm" disabled={isPending}>
        {isPending ? (
          <>
            <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
            Liberando…
          </>
        ) : (
          <>
            <RotateCcw className="size-3.5" data-icon="inline-start" aria-hidden="true" />
            Devolver para a IA
          </>
        )}
      </Button>
      {state.message && state.ok ? (
        <span className="text-xs text-muted-foreground">{state.message}</span>
      ) : null}
      {state.message && !state.ok ? (
        <span className="text-xs text-destructive" role="alert">
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
