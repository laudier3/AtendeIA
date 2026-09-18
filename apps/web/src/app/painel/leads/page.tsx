import type { Metadata } from 'next';
import Link from 'next/link';

import { Badge, cn } from '@smartatende/ui';
import {
  CONTACT_TYPE_LABELS,
  CONVERSATION_STATUS_LABELS,
  initialsOf,
  type ContactTypeKey,
  type ConversationStatusKey,
} from '@/components/painel/labels';
import { getContacts, requireTenantSession } from '@/lib/analytics';
import { formatCount, formatRelativeTime } from '@/lib/analytics-core';

export const metadata: Metadata = { title: 'Leads' };

type SearchParams = Promise<{ tipo?: string | string[] }>;

const TYPE_TABS: Array<{ value: 'ALL' | 'LEAD' | 'CLIENT'; label: string }> = [
  { value: 'ALL', label: 'Todos' },
  { value: 'LEAD', label: 'Leads' },
  { value: 'CLIENT', label: 'Clientes' },
];

/** Valida ?tipo= com allowlist (nunca string livre no Prisma). */
async function parseType(searchParams: SearchParams): Promise<'ALL' | 'LEAD' | 'CLIENT'> {
  const params = await searchParams;
  const raw = Array.isArray(params.tipo) ? params.tipo[0] : params.tipo;
  if (raw === 'LEAD' || raw === 'CLIENT') return raw;
  return 'ALL';
}

const LAST_STATUS_BADGE: Record<ConversationStatusKey, 'default' | 'outline' | 'secondary'> = {
  UNREAD: 'default',
  OPEN: 'outline',
  RESOLVED: 'secondary',
  AWAITING_HUMAN: 'default',
};

/**
 * Leads (Fase 4): contatos reais do tenant com contagem de conversas e
 * última atividade. Filtro por tipo via ?tipo= (allowlist).
 */
export default async function LeadsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireTenantSession();
  const type = await parseType(searchParams);
  const contacts = await getContacts(user.tenant.id, type);

  return (
    <div className="space-y-5">
      <section aria-label="Título e filtros">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Leads</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {formatCount(contacts.length)} {contacts.length === 1 ? 'contato' : 'contatos'} capturados
          pelo seu atendimento.
        </p>

        <nav
          aria-label="Filtrar por tipo de contato"
          className="mt-4 flex flex-wrap gap-1 rounded-lg border border-border bg-muted/40 p-0.5 w-fit"
        >
          {TYPE_TABS.map((tab) => {
            const active = tab.value === type;
            return (
              <Link
                key={tab.value}
                href={tab.value === 'ALL' ? '/painel/leads' : `/painel/leads?tipo=${tab.value}`}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'rounded-md px-3 py-1.5 text-xs font-medium outline-none transition-colors',
                  'focus-visible:ring-3 focus-visible:ring-ring/50',
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>
      </section>

      <section aria-label="Lista de contatos">
        {contacts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
            <p className="text-sm font-medium text-foreground">Nenhum contato encontrado</p>
            <p className="text-xs text-muted-foreground">
              Contatos capturados pelo WhatsApp aparecem aqui automaticamente.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card/60 px-2 py-1">
            {contacts.map((contact) => (
              <div
                key={contact.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/12 text-sm font-semibold text-primary ring-1 ring-primary/20">
                  <span aria-hidden="true">{initialsOf(contact.name)}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium">{contact.name}</span>
                    <Badge variant={contact.type === 'LEAD' ? 'default' : 'outline'}>
                      {CONTACT_TYPE_LABELS[contact.type as ContactTypeKey]}
                    </Badge>
                    {contact.lastStatus && (
                      <Badge variant={LAST_STATUS_BADGE[contact.lastStatus]}>
                        {CONVERSATION_STATUS_LABELS[contact.lastStatus]}
                      </Badge>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {contact.phone ?? 'Sem telefone'} ·{' '}
                    {contact.conversationCount === 1
                      ? '1 conversa'
                      : `${contact.conversationCount} conversas`}
                  </span>
                </span>
                <span className="shrink-0 text-right text-xs text-muted-foreground">
                  {contact.lastMessageAt ? (
                    <>
                      <span className="block">Última atividade</span>
                      {formatRelativeTime(contact.lastMessageAt)}
                    </>
                  ) : (
                    'Sem conversas'
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
