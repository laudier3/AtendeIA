'use client';

import { useActionState, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Loader2, Trash2 } from 'lucide-react';

import { Button, buttonVariants, cn } from '@smartatende/ui';
import { deleteConversationAction, type ConversationDeleteState } from '@/app/actions/messages';

type DeleteConversationButtonProps = {
  conversationId: string;
  /** row = lixeira discreta na linha da lista; page = botão do cabeçalho. */
  variant: 'row' | 'page';
  /** Volta para a lista após apagar (só faz sentido no cabeçalho). */
  redirectToList?: boolean;
};

/**
 * Botão de apagar conversa com confirmação (soft delete). Texto honesto:
 * a conversa some do painel e das notificações, as mensagens ficam
 * preservadas no banco e NADA muda no WhatsApp do cliente. A autorização
 * real é da server action (sessão + tenant + deletedAt: null no where).
 */
export function DeleteConversationButton({
  conversationId,
  variant,
  redirectToList = false,
}: DeleteConversationButtonProps) {
  const [open, setOpen] = useState(false);
  const [state, action, isPending] = useActionState<ConversationDeleteState, FormData>(
    deleteConversationAction,
    {},
  );

  // Fecha o dialog quando a action conclui com sucesso — padrão
  // "ajustar estado durante o render" (message-bubble.tsx).
  const [prevState, setPrevState] = useState(state);
  if (state !== prevState) {
    setPrevState(state);
    if (state.ok) setOpen(false);
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {variant === 'row' ? (
        <button
          type="button"
          aria-label="Apagar conversa"
          title="Apagar conversa"
          onClick={() => setOpen(true)}
          className="absolute right-2 top-2 z-10 flex size-8 items-center justify-center rounded-lg bg-background/90 text-muted-foreground opacity-0 ring-1 ring-border/60 outline-none transition-opacity hover:text-destructive focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <Trash2 className="size-4" aria-hidden="true" />
        </button>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <Trash2
            className="size-3.5 text-destructive"
            data-icon="inline-start"
            aria-hidden="true"
          />
          Apagar conversa
        </Button>
      )}

      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          <Dialog.Title className="text-lg font-bold tracking-tight">Apagar conversa?</Dialog.Title>
          <Dialog.Description className="mt-1.5 text-sm text-muted-foreground">
            A conversa deixa de aparecer no painel, nas notificações e nos relatórios. As mensagens
            ficam preservadas para consulta futura — nada muda no WhatsApp do cliente.
          </Dialog.Description>
          <form action={action} className="mt-5 space-y-3">
            <input type="hidden" name="conversationId" value={conversationId} />
            {redirectToList && <input type="hidden" name="redirectToList" value="list" />}
            <div className="flex justify-end gap-2">
              <Dialog.Close
                className={cn(
                  buttonVariants({ variant: 'outline' }),
                  'pointer-events-auto disabled:pointer-events-none disabled:opacity-50',
                )}
                disabled={isPending}
              >
                Cancelar
              </Dialog.Close>
              <Button type="submit" variant="destructive" disabled={isPending}>
                {isPending ? (
                  <>
                    <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                    Apagando…
                  </>
                ) : (
                  'Apagar'
                )}
              </Button>
            </div>
            {state.message && !state.ok ? (
              <p className="text-right text-xs text-destructive" role="alert">
                {state.message}
              </p>
            ) : null}
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
