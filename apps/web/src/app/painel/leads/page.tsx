import type { Metadata } from 'next';
import Link from 'next/link';

import { Badge, Button, cn } from '@smartatende/ui';
import { ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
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
import { CommercialKpiStrip } from '@/components/painel/commercial/commercial-kpi-strip';
import { FollowUpsSection } from '@/components/painel/commercial/follow-ups-section';
import { ContactFormDialog } from '@/components/painel/leads/contact-form-dialog';
import { ImportDialog } from '@/components/painel/leads/import-dialog';
import {
  ContactCheckbox,
  ContactSelectionBar,
  ContactSelectionProvider,
  SelectAllPageCheckbox,
} from '@/components/painel/leads/contact-selection';
import { SitesSection, type SiteCardData } from '@/components/painel/leads/sites-section';
import { requireTenantSession } from '@/lib/analytics';
import { formatCount, formatRelativeTime } from '@/lib/analytics-core';
import { getContactsPage, type ContactStageKey as ContactStageFilter } from '@/lib/contacts';
import { listSitesWithChosenOffer } from '@/lib/sites/store';

export const metadata: Metadata = { title: 'Inteligência Comercial' };
export const dynamic = 'force-dynamic';

type SearchParams = Promise<{
  aba?: string | string[];
  tipo?: string | string[];
  q?: string | string[];
  page?: string | string[];
  etapa?: string | string[];
  temperatura?: string | string[];
  origem?: string | string[];
  ordem?: string | string[];
}>;

const TYPE_TABS: Array<{ value: 'ALL' | 'LEAD' | 'CLIENT'; label: string }> = [
  { value: 'ALL', label: 'Todos' },
  { value: 'LEAD', label: 'Leads' },
  { value: 'CLIENT', label: 'Clientes' },
];

const PAGE_SIZE = 20;

const STAGE_FILTERS: Array<{ value: ContactStageFilter | ''; label: string }> = [
  { value: '', label: 'Todas as etapas' },
  { value: 'NEW', label: 'Novo' },
  { value: 'QUALIFYING', label: 'Em qualificação' },
  { value: 'INTERESTED', label: 'Interessado' },
  { value: 'NEGOTIATING', label: 'Em negociação' },
  { value: 'CLIENT', label: 'Cliente' },
  { value: 'INACTIVE', label: 'Inativo' },
  { value: 'RECOVERABLE', label: 'Recuperável' },
  { value: 'LOST', label: 'Perdido' },
];

const TEMPERATURE_FILTERS: Array<{ value: CommercialTemperatureKey | ''; label: string }> = [
  { value: '', label: 'Todas as temperaturas' },
  { value: 'HOT', label: 'Quente' },
  { value: 'WARM', label: 'Morno' },
  { value: 'COLD', label: 'Frio' },
];

const SOURCE_FILTERS: Array<{ value: ContactSourceKey | ''; label: string }> = [
  { value: '', label: 'Todas as origens' },
  { value: 'WHATSAPP', label: 'WhatsApp' },
  { value: 'MANUAL', label: 'Manual' },
  { value: 'IMPORT', label: 'Importado' },
];

/** Valida ?tipo= com allowlist (nunca string livre no Prisma). */
function parseType(raw: string | string[] | undefined): 'ALL' | 'LEAD' | 'CLIENT' {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'LEAD' || value === 'CLIENT') return value;
  return 'ALL';
}

/** Valida ?aba= com allowlist — contatos | sites | acompanhamentos. */
function parseAba(raw: string | string[] | undefined): 'contatos' | 'sites' | 'acompanhamentos' {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'sites') return 'sites';
  if (value === 'acompanhamentos') return 'acompanhamentos';
  return 'contatos';
}

function parseStage(raw: string | string[] | undefined): ContactStageFilter | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return STAGE_FILTERS.some((filter) => filter.value !== '' && filter.value === value)
    ? (value as ContactStageFilter)
    : undefined;
}

function parseTemperature(
  raw: string | string[] | undefined,
): CommercialTemperatureKey | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return TEMPERATURE_FILTERS.some((filter) => filter.value !== '' && filter.value === value)
    ? (value as CommercialTemperatureKey)
    : undefined;
}

function parseSource(raw: string | string[] | undefined): ContactSourceKey | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return SOURCE_FILTERS.some((filter) => filter.value !== '' && filter.value === value)
    ? (value as ContactSourceKey)
    : undefined;
}

function parseOrder(raw: string | string[] | undefined): 'created' | 'activity' {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === 'activity' ? 'activity' : 'created';
}

const LAST_STATUS_BADGE: Record<ConversationStatusKey, 'default' | 'outline' | 'secondary'> = {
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

/** Link de aba preservando busca e página. */
function tabHref(type: 'ALL' | 'LEAD' | 'CLIENT', q: string): string {
  const params = new URLSearchParams();
  if (type !== 'ALL') params.set('tipo', type);
  if (q) params.set('q', q);
  const suffix = params.toString();
  return suffix ? `/painel/leads?${suffix}` : '/painel/leads';
}

/** Link de paginação preservando tipo, busca e filtros comerciais. */
function pageHref(
  page: number,
  type: 'ALL' | 'LEAD' | 'CLIENT',
  q: string,
  filters: { etapa?: string; temperatura?: string; origem?: string; ordem?: string },
): string {
  const params = new URLSearchParams();
  if (type !== 'ALL') params.set('tipo', type);
  if (q) params.set('q', q);
  if (filters.etapa) params.set('etapa', filters.etapa);
  if (filters.temperatura) params.set('temperatura', filters.temperatura);
  if (filters.origem) params.set('origem', filters.origem);
  if (filters.ordem === 'activity') params.set('ordem', 'activity');
  params.set('page', String(page));
  return `/painel/leads?${params.toString()}`;
}

/**
 * Inteligência Comercial (nov/2026 — antes "Leads"): contatos reais do
 * tenant com qualificação por IA (temperatura/etapa), busca, paginação,
 * importação, acompanhamentos e seleção para campanhas.
 */
/** Abas de seção da página: contatos (padrão), acompanhamentos e sites. */
function LeadsTabs({ aba }: { aba: 'contatos' | 'sites' | 'acompanhamentos' }) {
  return (
    <nav
      aria-label="Seções da inteligência comercial"
      className="flex w-fit flex-wrap gap-1 rounded-lg border border-border bg-muted/40 p-0.5"
    >
      <Link
        href="/painel/leads"
        aria-current={aba === 'contatos' ? 'page' : undefined}
        className={cn(
          'rounded-md px-3 py-1.5 text-xs font-medium outline-none transition-colors',
          'focus-visible:ring-3 focus-visible:ring-ring/50',
          aba === 'contatos'
            ? 'bg-primary text-primary-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        Contatos
      </Link>
      <Link
        href="/painel/leads?aba=acompanhamentos"
        aria-current={aba === 'acompanhamentos' ? 'page' : undefined}
        className={cn(
          'rounded-md px-3 py-1.5 text-xs font-medium outline-none transition-colors',
          'focus-visible:ring-3 focus-visible:ring-ring/50',
          aba === 'acompanhamentos'
            ? 'bg-primary text-primary-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        Acompanhamentos
      </Link>
      <Link
        href="/painel/leads?aba=sites"
        aria-current={aba === 'sites' ? 'page' : undefined}
        className={cn(
          'rounded-md px-3 py-1.5 text-xs font-medium outline-none transition-colors',
          'focus-visible:ring-3 focus-visible:ring-ring/50',
          aba === 'sites'
            ? 'bg-primary text-primary-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        Sites
      </Link>
    </nav>
  );
}

export default async function LeadsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireTenantSession();
  const params = await searchParams;
  const aba = parseAba(params.aba);

  // Aba Acompanhamentos: follow-ups do tenant com aprovação em 1 clique.
  if (aba === 'acompanhamentos') {
    return (
      <div className="space-y-5">
        <LeadsTabs aba="acompanhamentos" />
        <FollowUpsSection tenantId={user.tenant.id} />
      </div>
    );
  }

  // Aba Sites: biblioteca de sites para as campanhas (Fase 9). A lista
  // de contatos nem é consultada aqui — cada aba tem seu próprio custo.
  if (aba === 'sites') {
    const sites = await listSitesWithChosenOffer(user.tenant.id);
    const serialized: SiteCardData[] = sites.map((site) => ({
      id: site.id,
      url: site.url,
      kind: site.kind,
      platform: site.platform,
      title: site.title,
      description: site.description,
      imageUrl: site.imageUrl,
      createdAt: site.createdAt.toISOString(),
      offers: site.offers,
    }));
    return (
      <div className="space-y-5">
        <LeadsTabs aba="sites" />
        <SitesSection sites={serialized} />
      </div>
    );
  }

  const type = parseType(params.tipo);
  const qRaw = Array.isArray(params.q) ? params.q[0] : params.q;
  const pageRaw = Array.isArray(params.page) ? params.page[0] : params.page;
  const q = (qRaw ?? '').slice(0, 100);
  const requestedPage = Number.parseInt(pageRaw ?? '1', 10);
  const page = Number.isInteger(requestedPage) && requestedPage >= 1 ? requestedPage : 1;
  const stage = parseStage(params.etapa);
  const temperature = parseTemperature(params.temperatura);
  const source = parseSource(params.origem);
  const order = parseOrder(params.ordem);
  const filters = {
    ...(stage ? { etapa: stage } : {}),
    ...(temperature ? { temperatura: temperature } : {}),
    ...(source ? { origem: source } : {}),
    ...(order === 'activity' ? { ordem: 'activity' as const } : {}),
  };
  const listFilters = {
    type,
    q,
    page,
    pageSize: PAGE_SIZE,
    ...(stage ? { stage } : {}),
    ...(temperature ? { temperature } : {}),
    ...(source ? { source } : {}),
    ...(order === 'activity' ? { order: 'activity' as const } : {}),
  };

  // Página além do total (ex.: URL velha) → volta para a 1ª em silêncio.
  const requested = await getContactsPage(user.tenant.id, listFilters);
  const result =
    page > requested.totalPages
      ? await getContactsPage(user.tenant.id, { ...listFilters, page: 1 })
      : requested;
  const currentPage = page > requested.totalPages ? 1 : page;
  const contacts = result.items;

  const exportParams = new URLSearchParams();
  if (type !== 'ALL') exportParams.set('tipo', type);
  if (q) exportParams.set('q', q);
  const exportHref = `/api/painel/leads/export${exportParams.toString() ? `?${exportParams}` : ''}`;

  return (
    <div className="space-y-5">
      <section aria-label="Título e indicadores">
        <LeadsTabs aba="contatos" />
        <h2 className="mt-4 text-2xl font-bold tracking-tight sm:text-3xl">
          Inteligência Comercial
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {formatCount(result.total)} {result.total === 1 ? 'contato' : 'contatos'} do seu
          atendimento — a IA qualifica, identifica oportunidades e prepara acompanhamentos que você
          aprova.
        </p>
        <div className="mt-4">
          <CommercialKpiStrip tenantId={user.tenant.id} />
        </div>
      </section>

      <section aria-label="Filtros">
        <div className="flex flex-wrap items-center gap-2">
          <nav
            aria-label="Filtrar por tipo de contato"
            className="flex flex-wrap gap-1 rounded-lg border border-border bg-muted/40 p-0.5 w-fit"
          >
            {TYPE_TABS.map((tab) => {
              const active = tab.value === type;
              return (
                <Link
                  key={tab.value}
                  href={tabHref(tab.value, q)}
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

          <form
            action="/painel/leads"
            method="get"
            className="flex min-w-0 flex-1 items-center gap-2 sm:max-w-xs"
          >
            {type !== 'ALL' ? <input type="hidden" name="tipo" value={type} /> : null}
            {filters.etapa ? <input type="hidden" name="etapa" value={filters.etapa} /> : null}
            {filters.temperatura ? (
              <input type="hidden" name="temperatura" value={filters.temperatura} />
            ) : null}
            {filters.origem ? <input type="hidden" name="origem" value={filters.origem} /> : null}
            {filters.ordem === 'activity' ? (
              <input type="hidden" name="ordem" value="activity" />
            ) : null}
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Buscar contatos</span>
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                name="q"
                defaultValue={q}
                placeholder="Buscar nome, telefone ou e-mail…"
                className="h-10 w-full rounded-lg border border-input bg-input/40 pl-9 pr-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            </label>
            <Button type="submit" variant="outline" className="h-10">
              Buscar
            </Button>
          </form>

          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              variant="outline"
              render={
                <Link href={exportHref} prefetch={false}>
                  <Download data-icon="inline-start" aria-hidden="true" />
                  Exportar
                </Link>
              }
            />
            <ImportDialog />
            <ContactFormDialog />
          </div>
        </div>

        {/* Filtros comerciais (etapa/temperatura/origem/ordenação) */}
        <form
          action="/painel/leads"
          method="get"
          className="mt-2 flex flex-wrap items-center gap-2"
        >
          {type !== 'ALL' ? <input type="hidden" name="tipo" value={type} /> : null}
          {q ? <input type="hidden" name="q" value={q} /> : null}
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            Etapa
            <select
              name="etapa"
              defaultValue={filters.etapa ?? ''}
              className="h-9 rounded-lg border border-input bg-input/40 px-2 text-xs text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {STAGE_FILTERS.map((filter) => (
                <option key={filter.value} value={filter.value}>
                  {filter.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            Temperatura
            <select
              name="temperatura"
              defaultValue={filters.temperatura ?? ''}
              className="h-9 rounded-lg border border-input bg-input/40 px-2 text-xs text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {TEMPERATURE_FILTERS.map((filter) => (
                <option key={filter.value} value={filter.value}>
                  {filter.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            Origem
            <select
              name="origem"
              defaultValue={filters.origem ?? ''}
              className="h-9 rounded-lg border border-input bg-input/40 px-2 text-xs text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {SOURCE_FILTERS.map((filter) => (
                <option key={filter.value} value={filter.value}>
                  {filter.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            Ordenar
            <select
              name="ordem"
              defaultValue={filters.ordem === 'activity' ? 'activity' : 'created'}
              className="h-9 rounded-lg border border-input bg-input/40 px-2 text-xs text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <option value="created">Mais recentes</option>
              <option value="activity">Última atividade</option>
            </select>
          </label>
          <Button type="submit" variant="ghost" size="sm">
            Filtrar
          </Button>
        </form>
      </section>

      <ContactSelectionProvider>
        <section aria-label="Lista de contatos">
          {contacts.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
              <p className="text-sm font-medium text-foreground">Nenhum contato encontrado</p>
              <p className="text-xs text-muted-foreground">
                Contatos capturados pelo WhatsApp aparecem aqui automaticamente.
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between px-2 pb-2">
                <span className="text-xs text-muted-foreground">
                  Selecione contatos para criar uma campanha de WhatsApp.
                </span>
                <SelectAllPageCheckbox ids={contacts.map((contact) => contact.id)} />
              </div>
              <div className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card/60 px-2 py-1">
                {contacts.map((contact) => (
                  // O checkbox fica FORA do Link: o clique nele não navega e o
                  // toggle nativo dispara o onChange normalmente (dentro de um
                  // Link o preventDefault mataria o change e a seleção travaria).
                  <div
                    key={contact.id}
                    className="flex items-center gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-sidebar-accent/60"
                  >
                    <ContactCheckbox contactId={contact.id} name={contact.name} />
                    <Link
                      href={`/painel/leads/${contact.id}`}
                      className="flex min-w-0 flex-1 flex-wrap items-center gap-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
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
                          {contact.temperature && (
                            <Badge variant={TEMPERATURE_BADGE[contact.temperature]}>
                              {COMMERCIAL_TEMPERATURE_LABELS[contact.temperature]}
                            </Badge>
                          )}
                          <Badge variant={STAGE_BADGE[contact.commercialStage]}>
                            {CONTACT_STAGE_LABELS[contact.commercialStage]}
                          </Badge>
                          {contact.lastStatus && (
                            <Badge variant={LAST_STATUS_BADGE[contact.lastStatus]}>
                              {CONVERSATION_STATUS_LABELS[contact.lastStatus]}
                            </Badge>
                          )}
                          {contact.source !== 'WHATSAPP' && (
                            <Badge variant="secondary">
                              {CONTACT_SOURCE_LABELS[contact.source as ContactSourceKey]}
                            </Badge>
                          )}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {formatContactPhone(contact.phone)} ·{' '}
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
                    </Link>
                  </div>
                ))}
              </div>
            </>
          )}

          {result.totalPages > 1 && (
            <nav
              aria-label="Paginação de contatos"
              className="mt-4 flex items-center justify-between gap-2 text-sm"
            >
              <span className="text-muted-foreground">
                Página {currentPage} de {result.totalPages}
              </span>
              <div className="flex gap-2">
                {currentPage > 1 ? (
                  <Button
                    variant="outline"
                    render={
                      <Link href={pageHref(currentPage - 1, type, q, filters)}>
                        <ChevronLeft data-icon="inline-start" aria-hidden="true" />
                        Anterior
                      </Link>
                    }
                  />
                ) : null}
                {currentPage < result.totalPages ? (
                  <Button
                    variant="outline"
                    render={
                      <Link href={pageHref(currentPage + 1, type, q, filters)}>
                        Próxima
                        <ChevronRight data-icon="inline-end" aria-hidden="true" />
                      </Link>
                    }
                  />
                ) : null}
              </div>
            </nav>
          )}
        </section>
        <ContactSelectionBar />
      </ContactSelectionProvider>
    </div>
  );
}
