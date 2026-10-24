'use client';

import { useEffect } from 'react';
import { useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import {
  resolveConversationAction,
  type ResolveConversationState,
} from '@/app/actions/evaluations';

/**
 * "Encerrar conversa": resolve a conversa e abre o convite de avaliação
 * no painel (estrelas). A action é idempotente e revalida a página.
 */
export function ResolveConversationButton({ conversationId }: { conversationId: string }) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<ResolveConversationState, FormData>(
    resolveConversationAction,
    {},
  );

  // Sucesso → re-renderiza a página (o widget de estrelas aparece).
  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={action} className="contents">
      <input type="hidden" name="conversationId" value={conversationId} />
      <Button type="submit" variant="outline" size="sm" disabled={isPending}>
        <CheckCircle2 className="size-4" data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Encerrando…' : 'Encerrar conversa'}
      </Button>
      {state.message && !state.ok ? (
        <span className="text-xs text-destructive" role="alert">
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
