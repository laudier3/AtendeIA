import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Phone, Star, StarOff } from 'lucide-react';

import { Badge } from '@smartatende/ui';
import { uuidSchema } from '@smartatende/validation';
import {
  CONTACT_TYPE_LABELS,
  CONVERSATION_STATUS_LABELS,
  initialsOf,
  type ContactTypeKey,
  type ConversationStatusKey,
} from '@/components/painel/labels';
import { ConversationFeed } from '@/components/painel/conversation-feed';
import { DeleteConversationButton } from '@/components/painel/delete-conversation-button';
import { getConversationDetail, requireTenantSession } from '@/lib/analytics';
import { formatDateTime } from '@/lib/analytics-core';

export const metadata: Metadata = { title: 'Conversa' };

const STATUS_BADGE_VARIANT: Record<ConversationStatusKey, 'default' | 'outline' | 'secondary'> = {
  UNREAD: 'default',
  OPEN: 'outline',
  RESOLVED: 'secondary',
  AWAITING_HUMAN: 'default',
};

/**
 * Detalhe de uma conversa (Fase 4): mensagens reais do tenant logado.
 * O id é validado como UUID e a query é filtrada por tenantId — uma
 * conversa de outro tenant resulta em 404, nunca em vazamento.
 * O envio de mensagens fica desabilitado até a fase do WhatsApp (F4):
 * estado real, sem botão falso. Mensagens da IA podem ser editadas/
 * apagadas SÓ no painel (o WhatsApp permanece como está — honesto),
 * com autorização revalidada na server action.
 */
export default async function ConversaDetalhePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireTenantSession();
  const { id } = await params;

  if (!uuidSchema.safeParse(id).success) notFound();
  const conversation = await getConversationDetail(user.tenant.id, id);
  if (!conversation) notFound();

  const status = conversation.status as ConversationStatusKey;
  const contactType = conversation.contact.type as ContactTypeKey;
  const rating = conversation.rating;

  return (
    <div className="space-y-4">
      <Link
        href="/painel/conversas"
        className="inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Voltar para conversas
      </Link>

      {/* Cabeçalho do contato */}
      <section
        aria-label="Contato da conversa"
        className="flex flex-wrap items-center gap-4 rounded-2xl border border-border/60 bg-card/60 px-5 py-4"
      >
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/12 text-base font-semibold text-primary ring-1 ring-primary/20">
          <span aria-hidden="true">{initialsOf(conversation.contact.name)}</span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-lg font-semibold tracking-tight">
              {conversation.contact.name}
            </h2>
            <Badge variant={STATUS_BADGE_VARIANT[status]}>
              {CONVERSATION_STATUS_LABELS[status]}
            </Badge>
            <Badge variant="ghost">{CONTACT_TYPE_LABELS[contactType]}</Badge>
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {conversation.contact.phone && (
              <span className="inline-flex items-center gap-1.5">
                <Phone className="size-3.5" aria-hidden="true" />
                {conversation.contact.phone}
              </span>
            )}
            <span>Iniciada em {formatDateTime(conversation.createdAt)}</span>
          </span>
        </span>
        {rating !== null && (
          <span
            className="flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1.5 text-sm font-semibold text-primary ring-1 ring-primary/20"
            aria-label={`Avaliação do cliente: ${rating} de 5`}
          >
            <span className="flex" aria-hidden="true">
              {[1, 2, 3, 4, 5].map((value) =>
                value <= rating ? (
                  <Star key={value} className="size-4 fill-current" />
                ) : (
                  <StarOff key={value} className="size-4 opacity-40" />
                ),
              )}
            </span>
            {rating}/5
          </span>
        )}
        <DeleteConversationButton conversationId={conversation.id} variant="page" redirectToList />
      </section>

      {/* Thread de mensagens — polling de 3s (ConversationFeed) */}
      <section
        aria-label="Mensagens da conversa"
        className="flex flex-col gap-3 rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
      >
        <ConversationFeed
          conversationId={conversation.id}
          initialMessages={conversation.messages}
        />
      </section>

      {/* Composer desabilitado (honesto): envio chega com o WhatsApp (F4) */}
      <section
        aria-label="Resposta"
        className="rounded-2xl border border-dashed border-border bg-card/40 p-4"
      >
        <p className="text-sm font-medium text-foreground">Responder pelo painel</p>
        <p className="mt-1 text-xs text-muted-foreground">
          O envio de mensagens pelo painel será habilitado junto com a integração do WhatsApp.
          Enquanto isso, sua IA continua respondendo sozinha quando configurada. Só a IA responde:
          sua IA responde automaticamente quando o WhatsApp está conectado.{' '}
          <Link
            href="/painel/integracoes"
            className="text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Ver integrações
          </Link>
        </p>
        <div className="mt-3 flex gap-2">
          <input
            disabled
            placeholder="Digite sua mensagem…"
            className="h-10 w-full cursor-not-allowed rounded-lg border border-border bg-muted/40 px-3 text-sm text-muted-foreground outline-none"
          />
          <button
            type="button"
            disabled
            className="shrink-0 cursor-not-allowed rounded-lg bg-primary/40 px-4 text-sm font-medium text-primary-foreground/60"
          >
            Enviar
          </button>
        </div>
      </section>
    </div>
  );
}
