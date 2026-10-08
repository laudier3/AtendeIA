import Link from 'next/link';

import { Badge } from '@smartatende/ui';
import type { ConversationListItem } from '@/lib/analytics';
import { formatRelativeTime } from '@/lib/analytics-core';
import { DeleteConversationButton } from '@/components/painel/delete-conversation-button';
import {
  CONTACT_TYPE_LABELS,
  CONVERSATION_STATUS_LABELS,
  initialsOf,
  type ContactTypeKey,
  type ConversationStatusKey,
} from './labels';

const STATUS_BADGE_VARIANT: Record<ConversationStatusKey, 'default' | 'outline' | 'secondary'> = {
  UNREAD: 'default',
  OPEN: 'outline',
  RESOLVED: 'secondary',
  AWAITING_HUMAN: 'default',
  HUMAN_ACTIVE: 'default',
};

/**
 * Linha de conversa (avatar, nome, badges de status/tipo, prévia e tempo
 * relativo) — componente server compartilhado por Visão geral, Conversas
 * e listas derivadas. Clique navega para a conversa; a lixeira (irmã do
 * Link — botão dentro de Link é HTML inválido) apaga via dialog.
 */
export function ConversationRow({ conversation }: { conversation: ConversationListItem }) {
  const status = conversation.status as ConversationStatusKey;
  const contactType = conversation.contactType as ContactTypeKey;

  return (
    <div className="group relative">
      <Link
        href={`/painel/conversas/${conversation.id}`}
        className="flex items-center gap-3 rounded-xl px-3 py-3 outline-none transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/12 text-sm font-semibold text-primary ring-1 ring-primary/20">
          <span aria-hidden="true">{initialsOf(conversation.contactName)}</span>
          {status === 'UNREAD' && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-primary ring-2 ring-background"
            />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium">{conversation.contactName}</span>
            <Badge variant={STATUS_BADGE_VARIANT[status]}>
              {CONVERSATION_STATUS_LABELS[status]}
            </Badge>
            <Badge variant="ghost">{CONTACT_TYPE_LABELS[contactType]}</Badge>
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {conversation.lastMessagePreview ?? 'Sem mensagens ainda.'}
          </span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatRelativeTime(conversation.lastMessageAt)}
        </span>
      </Link>
      <DeleteConversationButton conversationId={conversation.id} variant="row" />
    </div>
  );
}
