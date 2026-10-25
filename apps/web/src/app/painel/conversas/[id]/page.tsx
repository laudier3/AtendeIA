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
import { ContactHeaderCard } from '@/components/painel/conversas/contact-header-card';
import { DeleteConversationButton } from '@/components/painel/delete-conversation-button';
import { HumanComposer } from '@/components/painel/human-composer';
import { PanelRatingWidget } from '@/components/painel/panel-rating-widget';
import { ResolveConversationButton } from '@/components/painel/resolve-conversation-button';
import { ResumeHumanActiveButton } from '@/components/painel/resume-human-active-button';
import { getConversationDetail, requireTenantSession } from '@/lib/analytics';
import { formatDateTime } from '@/lib/analytics-core';
import { findPendingPanelInvite } from '@/lib/evaluations/eval-core';
import { getWhatsAppConnections } from '@/lib/whatsapp/connection';

export const metadata: Metadata = { title: 'Conversa' };

const STATUS_BADGE_VARIANT: Record<ConversationStatusKey, 'default' | 'outline' | 'secondary'> = {
  UNREAD: 'default',
  OPEN: 'outline',
  RESOLVED: 'secondary',
  AWAITING_HUMAN: 'default',
  HUMAN_ACTIVE: 'default',
};

/**
 * Detalhe de uma conversa (Fase 4): mensagens reais do tenant logado.
 * O id é validado como UUID e a query é filtrada por tenantId — uma
 * conversa de outro tenant resulta em 404, nunca em vazamento.
 * O envio pelo HUMANO usa a primeira conexão ACTIVE do tenant (checada
 * aqui no servidor — sem conexão o composer fica desabilitado, honesto).
 * Mensagens da IA podem ser editadas/apagadas SÓ no painel (o WhatsApp
 * permanece como está — honesto), com autorização revalidada na server
 * action.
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
  const connections = await getWhatsAppConnections(user.tenant.id);
  const hasActiveConnection = connections.some((connection) => connection.status === 'ACTIVE');
  // Convite de avaliação do painel pendente → widget de estrelas (§4).
  const pendingPanelInvite = await findPendingPanelInvite(user.tenant.id, id);

  return (
    <div className="space-y-4">
      <Link
        href="/painel/conversas"
        className="inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Voltar para conversas
      </Link>

      {/* Cabeçalho do contato — STICKY abaixo do header do painel (top-16 =
          64px): ao rolar a conversa, o operador sempre vê com quem fala.
          Fundo quase sólido + blur para as mensagens não vazarem por trás.
          No MOBILE colapsa em avatar + nome + ícone (ContactHeaderCard):
          tocar expande telefone/nota/ações, dando espaço à thread. */}
      <ContactHeaderCard
        avatar={
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/12 text-sm font-semibold text-primary ring-1 ring-primary/20 sm:size-12 sm:text-base">
            <span aria-hidden="true">{initialsOf(conversation.contact.name)}</span>
          </span>
        }
        title={
          <span className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-lg font-semibold tracking-tight">
              {conversation.contact.name}
            </h2>
            <Badge variant={STATUS_BADGE_VARIANT[status]}>
              {CONVERSATION_STATUS_LABELS[status]}
            </Badge>
            <Badge variant="ghost">{CONTACT_TYPE_LABELS[contactType]}</Badge>
          </span>
        }
        meta={
          <>
            {conversation.contact.phone && (
              <span className="inline-flex items-center gap-1.5">
                <Phone className="size-3.5" aria-hidden="true" />
                {conversation.contact.phone}
              </span>
            )}
            <span>Iniciada em {formatDateTime(conversation.createdAt)}</span>
          </>
        }
        aside={
          <>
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
            {status === 'HUMAN_ACTIVE' && (
              <ResumeHumanActiveButton conversationId={conversation.id} />
            )}
            {status !== 'RESOLVED' && (
              <ResolveConversationButton conversationId={conversation.id} />
            )}
            <DeleteConversationButton
              conversationId={conversation.id}
              variant="page"
              redirectToList
            />
          </>
        }
      />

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

      {/* Envio pelo humano — primeira conexão ACTIVE do tenant (sem ela,
          desabilitado com aviso honesto no composer) */}
      <HumanComposer
        conversationId={conversation.id}
        hasActiveConnection={hasActiveConnection}
        awaitingHuman={status === 'AWAITING_HUMAN'}
        humanActive={status === 'HUMAN_ACTIVE'}
      />

      {/* Avaliação do atendimento pelo painel (convite criado ao encerrar) */}
      {pendingPanelInvite ? <PanelRatingWidget inviteId={pendingPanelInvite.id} /> : null}
    </div>
  );
}
