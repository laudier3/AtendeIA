'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarPlus, ChevronLeft, ChevronRight, Loader2, Search } from 'lucide-react';

import { Button } from '@smartatende/ui';
import type { AppointmentListRow } from '@/lib/agenda/appointments';
import { formatBrazilDate, minutesToTimeLabel } from '@/lib/agenda/date-time';
import { AppointmentDetailPanel } from '@/components/painel/agenda/appointment-detail-panel';
import {
  AppointmentFormDialog,
  type BookingProfessionalOption,
  type BookingServiceOption,
} from '@/components/painel/agenda/appointment-form-dialog';
import { ProfessionalAvatar } from '@/components/painel/agenda/professional-avatar';
import { ORIGIN_LABELS, StatusBadge } from '@/components/painel/agenda/status';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

type ListResponse = {
  rows: AppointmentListRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

type Filters = {
  search: string;
  status: string;
  professionalId: string;
  serviceId: string;
  dateFrom: string;
  dateTo: string;
};

const EMPTY_FILTERS: Filters = {
  search: '',
  status: '',
  professionalId: '',
  serviceId: '',
  dateFrom: '',
  dateTo: '',
};

const STATUS_OPTIONS = [
  { value: 'PENDING', label: 'Pendente' },
  { value: 'CONFIRMED', label: 'Confirmado' },
  { value: 'IN_PROGRESS', label: 'Em andamento' },
  { value: 'COMPLETED', label: 'Concluído' },
  { value: 'CANCELLED', label: 'Cancelado' },
  { value: 'NO_SHOW', label: 'Não compareceu' },
] as const;

const PRECHART_BADGES: Record<
  Exclude<AppointmentListRow['preChartStatus'], 'NONE'>,
  { label: string; className: string }
> = {
  DRAFT: { label: 'Aguardando dados', className: 'bg-sky-500/10 text-sky-700 ring-sky-500/30' },
  PENDING_REVIEW: {
    label: 'Aguardando revisão',
    className: 'bg-amber-500/10 text-amber-700 ring-amber-500/30',
  },
  REVIEWED: {
    label: 'Revisado',
    className: 'bg-emerald-500/10 text-emerald-700 ring-emerald-500/30',
  },
  ERROR: { label: 'Erro', className: 'bg-destructive/10 text-destructive ring-destructive/30' },
};

/** Indicador do pré-prontuário na lista (spec out/2026) — vazio quando não
 * se aplica (agendamento manual/sem confirmação). */
function PreChartBadge({ status }: { status: AppointmentListRow['preChartStatus'] }) {
  if (status === 'NONE') return <span className="text-muted-foreground">—</span>;
  const badge = PRECHART_BADGES[status];
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${badge.className}`}
    >
      {badge.label}
    </span>
  );
}

/**
 * Tabela de agendamentos: busca, filtros, ordenação, paginação e clique
 * na linha → painel de detalhe com histórico. Inclui CANCELLED (a coluna
 * de status mostra). Dados SEMPRE da API — busca é server-side.
 */
export function AppointmentTable({
  professionals,
  services,
  canEdit,
}: {
  professionals: readonly BookingProfessionalOption[];
  services: readonly BookingServiceOption[];
  canEdit: boolean;
}) {
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [sort, setSort] = useState<'dateAsc' | 'dateDesc'>('dateAsc');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);

  const load = useCallback(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: '10', sort });
    if (filters.search) params.set('search', filters.search);
    if (filters.status) params.set('status', filters.status);
    if (filters.professionalId) params.set('professionalId', filters.professionalId);
    if (filters.serviceId) params.set('serviceId', filters.serviceId);
    if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
    if (filters.dateTo) params.set('dateTo', filters.dateTo);
    let alive = true;
    const controller = new AbortController();
    fetch(`/api/painel/agenda/appointments?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`list: ${response.status}`);
        const json = (await response.json()) as ListResponse;
        if (!alive) return;
        setData(json);
        setError(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(true);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [filters, sort, page]);

  useEffect(() => load(), [load, refreshKey]);

  const setFilter = (patch: Partial<Filters>) => {
    setPage(1);
    setFilters((current) => ({ ...current, ...patch }));
  };

  const rows = data?.rows ?? [];
  const totalPages = data?.totalPages ?? 1;

  return (
    <div className="space-y-4">
      {/* Filtros */}
      <section
        aria-label="Filtros e busca"
        className="rounded-2xl border border-border/60 bg-card/60 p-4"
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <label className="relative block">
            <span className="sr-only">Buscar</span>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              placeholder="Buscar por cliente, telefone, serviço ou profissional…"
              value={filters.search}
              onChange={(event) => setFilter({ search: event.target.value })}
              className={`${INPUT_CLASS} w-full pl-9`}
            />
          </label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Status</span>
              <select
                value={filters.status}
                onChange={(event) => setFilter({ status: event.target.value })}
                className={`${INPUT_CLASS} w-full`}
              >
                <option value="">Todos</option>
                {STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Profissional
              </span>
              <select
                value={filters.professionalId}
                onChange={(event) => setFilter({ professionalId: event.target.value })}
                className={`${INPUT_CLASS} w-full`}
              >
                <option value="">Todos</option>
                {professionals.map((professional) => (
                  <option key={professional.id} value={professional.id}>
                    {professional.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">De</span>
              <input
                type="date"
                value={filters.dateFrom}
                onChange={(event) => setFilter({ dateFrom: event.target.value })}
                className={`${INPUT_CLASS} w-full`}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Até</span>
              <input
                type="date"
                value={filters.dateTo}
                onChange={(event) => setFilter({ dateTo: event.target.value })}
                className={`${INPUT_CLASS} w-full`}
              />
            </label>
          </div>
        </div>
      </section>

      {error ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          Não foi possível carregar os agendamentos. Tente atualizar.
        </p>
      ) : null}

      {/* Tabela */}
      <section
        aria-label="Tabela de agendamentos"
        className="rounded-2xl border border-border/60 bg-card/60"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 pb-0">
          <p className="text-sm text-muted-foreground">
            {data ? `${data.total} agendamento${data.total === 1 ? '' : 's'}` : 'Carregando…'}
          </p>
          {/* Mobile: linha própria em coluna — o select não pode estourar a
              largura da página (opção longa dimensionava a página em 432px
              e deslocava o dialog de novo agendamento). */}
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <label className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground sm:flex-none">
              Ordenar
              <select
                value={sort}
                onChange={(event) => {
                  setPage(1);
                  setSort(event.target.value as 'dateAsc' | 'dateDesc');
                }}
                className={`${INPUT_CLASS} h-8 min-w-0 w-full sm:w-auto`}
              >
                <option value="dateAsc">Data: mais antigos primeiro</option>
                <option value="dateDesc">Data: mais recentes primeiro</option>
              </select>
            </label>
            {canEdit ? (
              <Button type="button" size="sm" onClick={() => setFormOpen(true)}>
                <CalendarPlus className="size-4" data-icon="inline-start" aria-hidden="true" />
                Novo agendamento
              </Button>
            ) : null}
          </div>
        </div>

        {!data ? (
          <p className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Carregando…
          </p>
        ) : rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Nenhum agendamento com os filtros atuais.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[52rem] text-sm">
              <thead>
                <tr className="border-y border-border/60 text-left text-xs uppercase text-muted-foreground">
                  <th scope="col" className="px-4 py-2 font-medium">
                    Cliente
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Serviço
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Profissional
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Data
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Hora
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Origem
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Pré-prontuário
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.id}
                    className="cursor-pointer border-b border-border/40 transition-colors last:border-0 hover:bg-primary/5"
                    onClick={() => setSelectedId(row.id)}
                  >
                    <td className="max-w-48 truncate px-4 py-2.5">
                      {row.contactName ?? row.clientName ?? 'Cliente'}
                      {row.contactPhone || row.clientPhone ? (
                        <span className="block text-xs text-muted-foreground">
                          {row.contactPhone ?? row.clientPhone}
                        </span>
                      ) : null}
                    </td>
                    <td className="max-w-44 truncate px-4 py-2.5 text-muted-foreground">
                      {row.serviceName ?? '—'}
                    </td>
                    <td className="max-w-44 truncate px-4 py-2.5 text-muted-foreground">
                      {row.professionalName ? (
                        <span className="flex items-center gap-1.5">
                          <ProfessionalAvatar
                            avatarUrl={row.professionalAvatarUrl}
                            name={row.professionalName}
                            className="size-6 shrink-0 rounded-md text-[9px]"
                          />
                          <span className="truncate">{row.professionalName}</span>
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                      {formatBrazilDate(row.date)}
                    </td>
                    <td className="px-4 py-2.5 tabular-nums">
                      {minutesToTimeLabel(row.startMinutes)}
                      <span className="text-xs text-muted-foreground">
                        {' '}
                        ({row.durationMinutes}min)
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {ORIGIN_LABELS[row.origin] ?? row.origin}
                    </td>
                    <td className="px-4 py-2.5">
                      <PreChartBadge status={row.preChartStatus} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Paginação */}
        {data && data.totalPages > 1 ? (
          <div className="flex items-center justify-between gap-3 p-4">
            <p className="text-xs text-muted-foreground">
              Página {data.page} de {data.totalPages}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                aria-label="Página anterior"
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                aria-label="Próxima página"
              >
                <ChevronRight className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      <AppointmentDetailPanel
        appointmentId={selectedId}
        canEdit={canEdit}
        onClose={() => setSelectedId(null)}
        onChanged={() => {
          setSelectedId(null);
          setRefreshKey((key) => key + 1);
        }}
      />
      <AppointmentFormDialog
        key="table-new"
        open={formOpen}
        onOpenChange={setFormOpen}
        onChanged={() => setRefreshKey((key) => key + 1)}
        services={services}
        professionals={professionals}
      />
    </div>
  );
}
