import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Badge } from '@smartatende/ui';
import { ArrowLeft, History, MessageSquare, Sparkles, Target } from 'lucide-react';
import {
  COMMERCIAL_TEMPERATURE_LABELS,
  CONTACT_SOURCE_LABELS,
  CONTACT_STAGE_LABELS,
  CONTACT_TYPE_LABELS,
  CONVERSATION_STATUS_LABELS,
  formatContactPhone,
  initialsOf,
  type CommercialTemperatureKey,
  type ContactSourceKey,
  type ContactStageKey,
  type ContactTypeKey,
  type ConversationStatusKey,
} from '@/components/painel/labels';
import { ContactTimeline } from '@/components/painel/commercial/contact-timeline';
import { FollowUpCard } from '@/components/painel/commercial/follow-up-card';
import { QualificationCard } from '@/components/painel/commercial/qualification-card';
import { ContactEditForm } from '@/components/painel/leads/contact-edit-form';
import { GenerateProfileButton } from '@/components/painel/leads/generate-profile-button';
import { requireTenantSession } from '@/lib/analytics';
import { formatDateTime, formatRelativeTime } from '@/lib/analytics-core';
import { getContactForTenant } from '@/lib/contacts';

export const metadata: Metadata = { title: 'Contato' };
export const dynamic = 'force-dynamic';

type PageParams = Promise<{ id: string }>;

const STATUS_BADGE: Record<ConversationStatusKey, 'default' | 'outline' | 'secondary'> = {
  UNREAD: 'default',
  OPEN: 'outline',
  RESOLVED: 'secondary',
  AWAITING_HUMAN: 'default',
  HUMAN_ACTIVE: 'default',
};

const STAGE_BADGE: Record<ContactStageKey, 'default' | 'outline' | 'secondary'> = {
  RECOVERABLE: 'default',
  INTERESTED: 'default',
  NEGOTIATING: 'default',
  CLIENT: 'outline',
  NEW: 'secondary',
  QUALIFYING: 'secondary',
  INACTIVE: 'secondary',
  LOST: 'secondary',
};

const TEMPERATURE_BADGE: Record<CommercialTemperatureKey, 'default' | 'outline' | 'secondary'> = {
  HOT: 'default',
  WARM: 'outline',
  COLD: 'secondary',
};

/**
 * Detalhe do contato (Inteligência Comercial, nov/2026): perfil gerado
 * por IA + qualificação comercial (temperatura/etapa/evidências) +
 * acompanhamentos aprovados pelo dono + linha do tempo 360°. Sempre
 * escopado por tenant — ids de outro tenant caem em 404.
 */
export default async function ContactDetailPage({ params }: { params: PageParams }) {
  const user = await requireTenantSession();
  const { id } = await params;
  const contact = await getContactForTenant(user.tenant.id, id);
  if (!contact) notFound();

  const profile = contact.profile;
  const hasProfile = profile !== null;

  return (
    <div className="space-y-5">
      <section aria-label="Cabeçalho do contato" className="flex flex-wrap items-center gap-4">
        <Link
          href="/painel/leads"
          className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-label="Voltar para a lista de contatos"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
        </Link>
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary/12 text-base font-semibold text-primary ring-1 ring-primary/20">
          <span aria-hidden="true">{initialsOf(contact.name)}</span>
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-bold tracking-tight sm:text-2xl">{contact.name}</h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>{formatContactPhone(contact.phone)}</span>
            {contact.email ? <span>{contact.email}</span> : null}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant={contact.type === 'LEAD' ? 'default' : 'outline'}>
            {CONTACT_TYPE_LABELS[contact.type as ContactTypeKey]}
          </Badge>
          {contact.temperature && (
            <Badge variant={TEMPERATURE_BADGE[contact.temperature]}>
              {COMMERCIAL_TEMPERATURE_LABELS[contact.temperature]}
            </Badge>
          )}
          <Badge variant={STAGE_BADGE[contact.commercialStage]}>
            {CONTACT_STAGE_LABELS[contact.commercialStage]}
          </Badge>
          <Badge variant="secondary">
            {CONTACT_SOURCE_LABELS[contact.source as ContactSourceKey]}
          </Badge>
        </div>
      </section>

      <QualificationCard tenantId={user.tenant.id} contactId={contact.id} />

      <FollowUpCard tenantId={user.tenant.id} contactId={contact.id} />

      <section
        aria-label="Perfil do cliente"
        className="rounded-2xl border border-border/60 bg-card/60 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
              <Sparkles className="size-4" aria-hidden="true" />
            </span>
            <div>
              <h3 className="text-sm font-semibold">Perfil do cliente</h3>
              <p className="text-xs text-muted-foreground">
                Resumo gerado com IA a partir das conversas no WhatsApp.
              </p>
            </div>
          </div>
          <GenerateProfileButton contactId={contact.id} />
        </div>

        {hasProfile ? (
          <div className="mt-4 space-y-4 text-sm">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Resumo
              </h4>
              <p className="mt-1 leading-relaxed">{profile.summary}</p>
            </div>
            {profile.interests.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Interesses
                </h4>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {profile.interests.map((interest) => (
                    <Badge key={interest} variant="outline">
                      {interest}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
            {profile.intent ? (
              <div>
                <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <Target className="size-3.5" aria-hidden="true" />
                  Intenção
                </h4>
                <p className="mt-1 leading-relaxed">{profile.intent}</p>
              </div>
            ) : null}
            {profile.generatedAt ? (
              <p className="text-xs text-muted-foreground">
                Gerado em {formatDateTime(new Date(profile.generatedAt))}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="mt-4 rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
            Sem perfil ainda. Clique em “Gerar perfil com IA” para resumir o que este cliente
            procurou nas conversas — ou preencha as anotações abaixo.
          </div>
        )}
      </section>

      <section
        aria-label="Editar contato"
        className="rounded-2xl border border-border/60 bg-card/60 p-5"
      >
        <h3 className="text-sm font-semibold">Dados do contato</h3>
        <div className="mt-4">
          <ContactEditForm
            contactId={contact.id}
            name={contact.name}
            phone={contact.phone}
            email={contact.email}
            type={contact.type}
            notes={contact.notes}
          />
        </div>
      </section>

      <section
        aria-label="Linha do tempo do contato"
        className="rounded-2xl border border-border/60 bg-card/60 p-5"
      >
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <History className="size-4 text-primary" aria-hidden="true" />
          Linha do tempo
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Conversas, agendamentos, pagamentos, acompanhamentos e qualificações deste contato.
        </p>
        <div className="mt-4">
          <ContactTimeline tenantId={user.tenant.id} contactId={contact.id} />
        </div>
      </section>

      <section
        aria-label="Conversas do contato"
        className="rounded-2xl border border-border/60 bg-card/60 p-5"
      >
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <MessageSquare
            className="size-4 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          Conversas
        </h3>
        {contact.conversations.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Este contato ainda não tem conversas no WhatsApp.
          </p>
        ) : (
          <div className="mt-3 divide-y divide-border/50">
            {contact.conversations.map((conversation) => (
              <Link
                key={conversation.id}
                href={`/painel/conversas/${conversation.id}`}
                className="flex flex-wrap items-center gap-3 rounded-lg px-1 py-2.5 outline-none transition-colors hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    Conversa de{' '}
                    {formatRelativeTime(conversation.lastMessageAt ?? contact.createdAt)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {conversation.lastMessageAt
                      ? `Última mensagem: ${formatDateTime(conversation.lastMessageAt)}`
                      : 'Sem mensagens'}
                  </span>
                </span>
                <Badge variant={STATUS_BADGE[conversation.status as ConversationStatusKey]}>
                  {CONVERSATION_STATUS_LABELS[conversation.status as ConversationStatusKey]}
                </Badge>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
