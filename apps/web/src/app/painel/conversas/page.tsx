import type { Metadata } from 'next';
import Link from 'next/link';

import { cn } from '@smartatende/ui';
import { ConversationRow } from '@/components/painel/conversation-row';
import { ConversationSearch } from '@/components/painel/conversation-search';
import {
  VALID_STATUS_FILTERS,
  getTenantSettings,
  requireTenantSession,
  searchConversations,
  type ConversationStatusFilter,
} from '@/lib/analytics';
import { formatCount } from '@/lib/analytics-core';
import { getWhatsAppConnections } from '@/lib/whatsapp/connection';

export const metadata: Metadata = { title: 'Conversas' };

type SearchParams = Promise<{ q?: string | string[]; status?: string | string[] }>;

const STATUS_TABS: Array<{ value: ConversationStatusFilter; label: string }> = [
  { value: 'ALL', label: 'Todas' },
  { value: 'OPEN', label: 'Em andamento' },
  { value: 'UNREAD', label: 'Não lido' },
  // Pseudo-filtro HUMAN: aguardando atendente + atendimento humano em curso.
  { value: 'HUMAN', label: 'Aguardando humano' },
  { value: 'RESOLVED', label: 'Resolvido' },
];

/** Lê e valida ?q= e ?status= (allowlist — nunca passa string livre ao Prisma). */
async function parseFilters(
  searchParams: SearchParams,
): Promise<{ q: string; status: ConversationStatusFilter }> {
  const params = await searchParams;
  const rawQ = Array.isArray(params.q) ? params.q[0] : params.q;
  const rawStatus = Array.isArray(params.status) ? params.status[0] : params.status;
  const status: ConversationStatusFilter = VALID_STATUS_FILTERS.includes(
    rawStatus as ConversationStatusFilter,
  )
    ? (rawStatus as ConversationStatusFilter)
    : 'ALL';
  return { q: (rawQ ?? '').slice(0, 100), status };
}

/** Tabs de status preservando o termo de busca atual. */
function statusHref(status: ConversationStatusFilter, q: string): string {
  const params = new URLSearchParams();
  if (q.trim().length > 0) params.set('q', q.trim());
  if (status !== 'ALL') params.set('status', status);
  const qs = params.toString();
  return qs ? `/painel/conversas?${qs}` : '/painel/conversas';
}

export default async function ConversasPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireTenantSession();
  const settings = await getTenantSettings(user.tenant.id);
  const { q, status } = await parseFilters(searchParams);
  const conversations = await searchConversations(user.tenant.id, q, status, 50);

  const hasFilters = q.trim().length > 0 || status !== 'ALL';
  const whatsAppConnections = await getWhatsAppConnections(user.tenant.id);
  const hasActiveConnection = whatsAppConnections.some(
    (connection) => connection.status === 'ACTIVE',
  );

  return (
    <div className="space-y-5">
      <section aria-label="Título e filtros">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Conversas</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {formatCount(conversations.length)}{' '}
          {conversations.length === 1 ? 'conversa encontrada' : 'conversas encontradas'} no seu
          atendimento.
        </p>
        {settings?.whatsappNumber ? (
          <p className="mt-1 text-sm text-muted-foreground">
            Atendimento pelo número:{' '}
            <span className="font-medium text-foreground">{settings.whatsappNumber}</span>
          </p>
        ) : null}
        {settings?.whatsappNumber && !hasActiveConnection ? (
          <p className="mt-1 text-sm text-muted-foreground">
            Conecte o número na{' '}
            <Link
              href="/painel/integracoes"
              className="font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              aba Integrações
            </Link>{' '}
            para a IA começar a atender.
          </p>
        ) : null}

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <ConversationSearch initialQuery={q} status={status} />
          <nav
            aria-label="Filtrar por status"
            className="flex flex-wrap gap-1 rounded-lg border border-border bg-muted/40 p-0.5"
          >
            {STATUS_TABS.map((tab) => {
              const active = tab.value === status;
              return (
                <Link
                  key={tab.value}
                  href={statusHref(tab.value, q)}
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
        </div>
      </section>

      <section aria-label="Lista de conversas">
        {conversations.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
            <p className="text-sm font-medium text-foreground">
              {hasFilters ? 'Nenhuma conversa encontrada' : 'Nenhuma conversa ainda'}
            </p>
            <p className="text-xs text-muted-foreground">
              {hasFilters
                ? 'Tente outro termo de busca ou remova os filtros.'
                : 'Quando clientes conversarem com sua IA, elas aparecem aqui.'}
            </p>
            {hasFilters && (
              <Link
                href="/painel/conversas"
                className="mt-2 rounded-lg px-3 py-1.5 text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                Limpar filtros
              </Link>
            )}
          </div>
        ) : (
          <div className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card/60 px-2 py-1">
            {conversations.map((conversation) => (
              <ConversationRow key={conversation.id} conversation={conversation} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
