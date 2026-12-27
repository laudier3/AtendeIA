'use client';

import { useActionState, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Button, buttonVariants, cn } from '@smartatende/ui';
import { Check, CheckCheck, CircleAlert, Loader2, Pencil, Trash2 } from 'lucide-react';

import {
  deleteMessageAction,
  editMessageAction,
  type MessageActionState,
} from '@/app/actions/messages';
import { formatDateTime, formatTime } from '@/lib/analytics-core';
import { parseInlineFormatting } from '@/lib/message-format';

export type MessageBubbleData = {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  body: string;
  createdAt: Date;
  editedAt: Date | null;
  deletedAt: Date | null;
  /** Status da Meta (ticks ✓✓). null = mensagem antiga/sem confirmação. */
  deliveryStatus: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | null;
  deliveredAt: Date | null;
  readAt: Date | null;
  /** Tipo declarado pela Meta (audio, image...) — null = texto. */
  messageType: string | null;
  /** URL do mídia resolvida (expira na Meta). */
  mediaUrl: string | null;
};

/**
 * Corpo da mensagem: markdown da IA renderizado (negrito/itálico/riscado,
 * nunca asteriscos crus) e mídia com player quando a URL foi resolvida
 * (áudio tocável); sem URL, rótulo amigável (nunca "unsupported/audio").
 */
function MessageBody({ message }: { message: MessageBubbleData }) {
  if (message.messageType === 'audio' && message.mediaUrl) {
    return (
      <div className="space-y-1.5">
        <audio
          controls
          preload="metadata"
          src={message.mediaUrl}
          className="h-10 w-56 max-w-full"
        />
        <p className="break-words whitespace-pre-wrap text-xs text-muted-foreground">
          {message.body !== 'Áudio' ? message.body : ''}
        </p>
      </div>
    );
  }
  if (message.messageType !== null && message.messageType !== 'text') {
    // Rótulo amigável já vem no body (inbound-core) — mídia sem URL
    // resolvida aparece como "Áudio"/"Foto" etc., nunca jargão técnico.
    return <p className="break-words whitespace-pre-wrap">{message.body}</p>;
  }
  const tokens = parseInlineFormatting(message.body);
  return (
    <p className="break-words whitespace-pre-wrap">
      {tokens.map((token, index) =>
        token.lineBreak ? (
          <br key={index} />
        ) : (
          <span
            key={index}
            className={[
              token.bold ? 'font-semibold' : '',
              token.italic ? 'italic' : '',
              token.strike ? 'line-through' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {token.text}
          </span>
        ),
      )}
    </p>
  );
}

/**
 * Balão de mensagem da conversa (Fase 4) com edição/apagamento para
 * mensagens ENVIADAS pela IA. HONESTIDADE WhatsApp (spec §13): editar
 * ou apagar muda somente o painel — a Cloud API não edita/apaga
 * mensagem já enviada, e a interface diz isso em todo ponto de contato
 * (aviso no editor, aviso no dialog de apagar, tooltip do "editada").
 * A autorização real é da server action (sessão + tenant no servidor);
 * aqui o id só passa para a busca escopada.
 */

/**
 * Ticks de entrega estilo WhatsApp (só OUTBOUND): ✓ cinza = enviada à
 * Meta (ou mensagem antiga sem status), ✓✓ cinza = entregue, ✓✓ azul =
 * lida, alerta vermelho = falha. O status só progride no servidor — o
 * client apenas exibe o que o stream/polling de segurança já trouxe.
 */
function DeliveryTicks({
  status,
  deliveredAt,
  readAt,
}: {
  status: MessageBubbleData['deliveryStatus'];
  deliveredAt: Date | null;
  readAt: Date | null;
}) {
  if (status === 'FAILED') {
    return <CircleAlert className="size-3.5 text-destructive" aria-label="Falha no envio" />;
  }
  if (status === 'READ') {
    return (
      <CheckCheck
        className="size-3.5 text-sky-500"
        aria-label={readAt ? `Lida ${formatTime(readAt)}` : 'Lida'}
      />
    );
  }
  if (status === 'DELIVERED') {
    return (
      <CheckCheck
        className="size-3.5"
        aria-label={deliveredAt ? `Entregue ${formatTime(deliveredAt)}` : 'Entregue'}
      />
    );
  }
  return <Check className="size-3.5" aria-label="Enviada" />;
}

export function MessageBubble({ message }: { message: MessageBubbleData }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.body);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const [editState, editAction, editPending] = useActionState<MessageActionState, FormData>(
    editMessageAction,
    {},
  );
  const [deleteState, deleteAction, deletePending] = useActionState<MessageActionState, FormData>(
    deleteMessageAction,
    {},
  );

  // Fecha o editor/dialog quando a action conclui com sucesso — padrão
  // React "ajustar estado durante o render" (comparando o estado novo
  // com o anterior), sem setState dentro de effect. O servidor revalida
  // a página e o corpo novo/"Mensagem apagada" chega via props; o
  // rascunho é recarregado no clique de Editar, então não precisa de
  // sincronização por effect.
  const [prevEditState, setPrevEditState] = useState(editState);
  if (editState !== prevEditState) {
    setPrevEditState(editState);
    if (editState.ok) setEditing(false);
  }
  const [prevDeleteState, setPrevDeleteState] = useState(deleteState);
  if (deleteState !== prevDeleteState) {
    setPrevDeleteState(deleteState);
    if (deleteState.ok) setConfirmOpen(false);
  }

  const outbound = message.direction === 'OUTBOUND';
  const deleted = message.deletedAt !== null;
  // Apenas resposta da IA, ainda não apagada, pode ser editada/apagada.
  const actionable = outbound && !deleted;

  if (deleted) {
    return (
      <div
        className={cn(
          'max-w-[85%] rounded-2xl px-4 py-2.5 text-sm sm:max-w-[70%]',
          outbound
            ? 'self-end rounded-br-md bg-primary/5 text-muted-foreground ring-1 ring-primary/15'
            : 'self-start rounded-bl-md bg-muted/60 text-muted-foreground',
        )}
      >
        <p className="break-words italic">Mensagem apagada</p>
        <p
          className={cn(
            'mt-1 flex items-center gap-1 text-[11px] text-muted-foreground/70',
            outbound && 'justify-end',
          )}
        >
          {formatDateTime(message.createdAt)}
        </p>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'group relative max-w-[85%] rounded-2xl px-4 py-2.5 text-sm sm:max-w-[70%]',
        outbound
          ? 'self-end rounded-br-md bg-primary/15 text-foreground ring-1 ring-primary/20'
          : 'self-start rounded-bl-md bg-muted text-foreground',
      )}
    >
      {editing ? (
        <form action={editAction} className="space-y-2">
          <input type="hidden" name="messageId" value={message.id} />
          <textarea
            name="body"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={3}
            maxLength={4096}
            aria-label="Texto da mensagem"
            aria-invalid={editState.message && !editState.ok ? true : undefined}
            className="w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30"
          />
          <p className="text-xs text-muted-foreground">
            A alteração vale apenas para o painel — a mensagem enviada no WhatsApp permanece
            original.
          </p>
          {editState.message && !editState.ok ? (
            <p className="text-xs text-destructive" role="alert">
              {editState.message}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={editPending}>
              {editPending ? 'Salvando…' : 'Salvar'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={editPending}
              onClick={() => {
                setEditing(false);
                setDraft(message.body);
              }}
            >
              Cancelar
            </Button>
          </div>
        </form>
      ) : (
        <>
          <MessageBody message={message} />
          <p
            className={cn(
              'mt-1 flex items-center gap-1 text-[11px] text-muted-foreground',
              outbound && 'justify-end',
            )}
          >
            {outbound && (
              <DeliveryTicks
                status={message.deliveryStatus}
                deliveredAt={message.deliveredAt}
                readAt={message.readAt}
              />
            )}
            {formatDateTime(message.createdAt)}
            {message.editedAt ? (
              <span
                className="italic"
                title="A mensagem foi alterada no painel — a enviada no WhatsApp permanece original."
              >
                · editada
              </span>
            ) : null}
          </p>
        </>
      )}

      {/* Ações — visíveis no hover/foco; sempre alcançáveis por teclado */}
      {actionable && !editing ? (
        <div
          className={cn(
            'absolute -top-3 flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 focus-within:opacity-100',
            outbound ? '-left-2' : '-right-2',
          )}
        >
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label="Editar mensagem (apenas no painel)"
            onClick={() => {
              setDraft(message.body);
              setEditing(true);
            }}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label="Apagar mensagem (apenas no painel)"
            onClick={() => setConfirmOpen(true)}
          >
            <Trash2 className="size-3.5 text-destructive" />
          </Button>
        </div>
      ) : null}

      {/* Confirmação de apagar — soft delete somente no painel */}
      <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
          <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
            <Dialog.Title className="text-lg font-bold tracking-tight">
              Apagar mensagem?
            </Dialog.Title>
            <Dialog.Description className="mt-1.5 text-sm text-muted-foreground">
              Essa ação não poderá ser desfeita. A mensagem enviada ao contato no WhatsApp continua
              existindo — ela é apagada apenas aqui no painel.
            </Dialog.Description>
            <form action={deleteAction} className="mt-5 space-y-3">
              <input type="hidden" name="messageId" value={message.id} />
              <div className="flex justify-end gap-2">
                <Dialog.Close
                  className={cn(
                    buttonVariants({ variant: 'outline' }),
                    'pointer-events-auto disabled:pointer-events-none disabled:opacity-50',
                  )}
                  disabled={deletePending}
                >
                  Cancelar
                </Dialog.Close>
                <Button type="submit" variant="destructive" disabled={deletePending}>
                  {deletePending ? (
                    <>
                      <Loader2
                        className="animate-spin"
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                      Apagando…
                    </>
                  ) : (
                    'Apagar'
                  )}
                </Button>
              </div>
              {deleteState.message && !deleteState.ok ? (
                <p className="text-right text-xs text-destructive" role="alert">
                  {deleteState.message}
                </p>
              ) : null}
            </form>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
