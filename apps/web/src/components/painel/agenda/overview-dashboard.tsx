'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  CalendarPlus,
  CalendarX2,
  CheckCircle2,
  Clock3,
  Hourglass,
  Loader2,
  Percent,
  RefreshCw,
} from 'lucide-react';

import { Button } from '@smartatende/ui';
import type { AgendaOverview } from '@/lib/agenda/appointments';
import { formatBrazilDate, minutesToTimeLabel } from '@/lib/agenda/date-time';
import { ActivationChecklist } from '@/components/painel/agenda/activation-checklist';
import { ProfessionalAvatar } from '@/components/painel/agenda/professional-avatar';
import { StatusBadge } from '@/components/painel/agenda/status';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

export type OverviewOption = { id: string; name: string };

/** Filtro ativo do dashboard (vira query da API — tudo calculado no
 * servidor, nada de fake no client). */
type OverviewFilter = {
  dateFrom: string;
  dateTo: string;
  professionalId: string;
  serviceId: string;
  status: string;
};

const EMPTY_FILTER: OverviewFilter = {
  dateFrom: '',
  dateTo: '',
  professionalId: '',
  serviceId: '',
  status: '',
};

const STATUS_FILTER_OPTIONS = [
  { value: 'PENDING', label: 'Pendente' },
  { value: 'CONFIRMED', label: 'Confirmado' },
  { value: 'IN_PROGRESS', label: 'Em andamento' },
  { value: 'COMPLETED', label: 'Concluído' },
  { value: 'CANCELLED', label: 'Cancelado' },
  { value: 'NO_SHOW', label: 'Não compareceu' },
] as const;

function fetchOverview(filter: OverviewFilter, signal: AbortSignal): Promise<AgendaOverview> {
  const params = new URLSearchParams();
  if (filter.dateFrom) params.set('dateFrom', filter.dateFrom);
  if (filter.dateTo) params.set('dateTo', filter.dateTo);
  if (filter.professionalId) params.set('professionalId', filter.professionalId);
  if (filter.serviceId) params.set('serviceId', filter.serviceId);
  if (filter.status) params.set('status', filter.status);
  return fetch(`/api/painel/agenda/overview?${params}`, { signal }).then(async (response) => {
    if (!response.ok) throw new Error(`overview: ${response.status}`);
    return (await response.json()) as AgendaOverview;
  });
}

/**
 * Visão geral da agenda: indicadores REAIS (agendamentos no período,
 * pendências, cancelamentos, ocupação e próximos 7 dias) com filtros por
 * período, profissional, serviço e status — cada cartão reflete o filtro
 * ativo. O período padrão é HOJE. Ações rápidas levam às outras subabas.
 */
export function OverviewDashboard({
  professionals,
  services,
  checklist,
}: {
  professionals: readonly OverviewOption[];
  services: readonly OverviewOption[];
  checklist: {
    slug: string;
    hasWhatsApp: boolean;
    serviceCount: number;
    professionalCount: number;
    hasSchedule: boolean;
    hasAppointments: boolean;
  };
}) {
  const [filter, setFilter] = useState<OverviewFilter>(EMPTY_FILTER);
  const [overview, setOverview] = useState<AgendaOverview | null>(null);
  const [error, setError] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const filterKey = JSON.stringify([filter, refreshKey]);
  const [resultKey, setResultKey] = useState<string | null>(null);
  const loading = resultKey !== filterKey;
  const data = resultKey === filterKey ? overview : null;

  useEffect(() => {
    const controller = new AbortController();
    fetchOverview(filter, controller.signal)
      .then((json) => {
        setOverview(json);
        setError(false);
        setResultKey(filterKey);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(true);
        setResultKey(filterKey);
      });
    return () => controller.abort();
  }, [filterKey, filter, refreshKey]);

  const periodLabel =
    filter.dateFrom || filter.dateTo
      ? `${formatBrazilDate((filter.dateFrom || data?.period.from) ?? '')}${
          filter.dateTo ? ` – ${formatBrazilDate(filter.dateTo)}` : ''
        }`
      : 'hoje';

  return (
    <div className="space-y-4">
      <ActivationChecklist {...checklist} />

      {/* Filtros */}
      <section aria-label="Filtros" className="rounded-2xl border border-border/60 bg-card/60 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">De</span>
            <input
              type="date"
              value={filter.dateFrom}
              onChange={(event) =>
                setFilter((current) => ({ ...current, dateFrom: event.target.value }))
              }
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Até</span>
            <input
              type="date"
              value={filter.dateTo}
              onChange={(event) =>
                setFilter((current) => ({ ...current, dateTo: event.target.value }))
              }
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Profissional
            </span>
            <select
              value={filter.professionalId}
              onChange={(event) =>
                setFilter((current) => ({ ...current, professionalId: event.target.value }))
              }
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
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Serviço</span>
            <select
              value={filter.serviceId}
              onChange={(event) =>
                setFilter((current) => ({ ...current, serviceId: event.target.value }))
              }
              className={`${INPUT_CLASS} w-full`}
            >
              <option value="">Todos</option>
              {services.map((service) => (
                <option key={service.id} value={service.id}>
                  {service.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Status</span>
            <select
              value={filter.status}
              onChange={(event) =>
                setFilter((current) => ({ ...current, status: event.target.value }))
              }
              className={`${INPUT_CLASS} w-full`}
            >
              <option value="">Todos</option>
              {STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRefreshKey((key) => key + 1)}
              className="h-10 w-full gap-1.5 border border-border"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Atualizar
            </Button>
          </div>
        </div>
      </section>

      {error ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          Não foi possível carregar os indicadores. Tente atualizar.
        </p>
      ) : null}

      {/* KPIs — cada cartão reflete o filtro ativo */}
      <section aria-label="Indicadores" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <KpiCard
          icon={CalendarPlus}
          label={`Agendamentos ${periodLabel === 'hoje' ? 'hoje' : 'no período'}`}
          value={data?.totalPeriod}
          loading={loading}
        />
        <KpiCard
          icon={Hourglass}
          label="Aguardando confirmação"
          value={data?.pendingConfirmations}
          loading={loading}
        />
        <KpiCard
          icon={CalendarX2}
          label={`Cancelados ${periodLabel === 'hoje' ? 'hoje' : 'no período'}`}
          value={data?.cancellationsInPeriod}
          loading={loading}
        />
        <KpiCard
          icon={Percent}
          label={`Ocupação ${periodLabel === 'hoje' ? 'hoje' : 'média'}`}
          value={data?.occupancyRate === null ? null : data?.occupancyRate}
          suffix="%"
          {...(data?.occupancyRate === null && !loading ? { note: 'Sem grade no período' } : {})}
          loading={loading}
        />
        <KpiCard
          icon={Clock3}
          label="Próximos 7 dias"
          value={data?.upcomingWeek}
          loading={loading}
        />
        <KpiCard
          icon={CheckCircle2}
          label="Concluídos no período"
          value={data ? (data.statusCounts.COMPLETED ?? 0) : undefined}
          loading={loading}
        />
      </section>

      <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
        {/* Próximos agendamentos */}
        <section
          aria-label="Próximos agendamentos"
          className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
        >
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-base font-semibold tracking-tight">Próximos agendamentos</h3>
            <Link
              href="/painel/agenda/agendamentos"
              className="text-sm font-medium text-primary hover:underline"
            >
              Ver todos
            </Link>
          </div>
          {loading ? (
            <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Carregando…
            </p>
          ) : (data?.nextAppointments.length ?? 0) === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Nenhum agendamento futuro com os filtros atuais.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-border/60">
              {data?.nextAppointments.map((appointment) => (
                <li
                  key={appointment.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">
                      {appointment.contactName ?? appointment.clientName ?? 'Cliente'}
                      <span className="font-normal text-muted-foreground">
                        {' '}
                        — {formatBrazilDate(appointment.date)} às{' '}
                        {minutesToTimeLabel(appointment.startMinutes)}
                      </span>
                    </p>
                    <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                      {appointment.professionalName ? (
                        <ProfessionalAvatar
                          avatarUrl={appointment.professionalAvatarUrl}
                          name={appointment.professionalName}
                          className="size-4 shrink-0 rounded text-[8px]"
                        />
                      ) : null}
                      <span className="truncate">
                        {[appointment.serviceName, appointment.professionalName]
                          .filter(Boolean)
                          .join(' · ') || 'Sem serviço definido'}
                      </span>
                    </p>
                  </div>
                  <StatusBadge status={appointment.status} />
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Próximos 7 dias + ações rápidas */}
        <div className="space-y-4">
          <section
            aria-label="Próximos 7 dias"
            className="rounded-2xl border border-border/60 bg-card/60 p-4"
          >
            <h3 className="text-base font-semibold tracking-tight">Próximos 7 dias</h3>
            <ul className="mt-3 space-y-2">
              {(data?.next7Days ?? []).map((day) => (
                <li key={day.date} className="flex items-center gap-2 text-sm">
                  <span className="w-9 shrink-0 text-xs uppercase text-muted-foreground">
                    {day.weekday}
                  </span>
                  <div
                    className="h-5 rounded-md bg-primary/80"
                    style={{
                      width:
                        day.count === 0
                          ? '0.25rem'
                          : `${Math.max(16, (day.count * 100) / Math.max(1, Math.max(...(data?.next7Days.map((d) => d.count) ?? [1]))))}%`,
                    }}
                    aria-hidden="true"
                  />
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {day.count}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-label="Ações rápidas"
            className="rounded-2xl border border-border/60 bg-card/60 p-4"
          >
            <h3 className="text-base font-semibold tracking-tight">Ações rápidas</h3>
            <div className="mt-3 grid gap-2">
              <Link
                href="/painel/agenda/calendario?novo=1"
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-background/40 px-3 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary/40"
              >
                <CalendarPlus className="size-4 text-primary" aria-hidden="true" />
                Novo agendamento
              </Link>
              <Link
                href="/painel/agenda/disponibilidade"
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-background/40 px-3 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary/40"
              >
                <Clock3 className="size-4 text-primary" aria-hidden="true" />
                Disponibilidade e horários
              </Link>
              <Link
                href="/painel/agenda/profissionais"
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-background/40 px-3 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary/40"
              >
                <CalendarX2 className="size-4 text-primary" aria-hidden="true" />
                Profissionais
              </Link>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function KpiCard({
  icon: Icon,
  label,
  value,
  suffix,
  note,
  loading,
}: {
  icon: typeof CalendarPlus;
  label: string;
  value: number | null | undefined;
  suffix?: string;
  note?: string;
  loading: boolean;
}) {
  return (
    <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <Icon className="size-4 text-primary" aria-hidden="true" />
      </div>
      {loading ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          Carregando…
        </p>
      ) : (
        <>
          <p className="mt-1 text-3xl font-bold tracking-tight tabular-nums">
            {value === null ? '—' : (value ?? 0)}
            {value !== null ? <span className="text-lg font-semibold">{suffix}</span> : null}
          </p>
          {note ? <p className="mt-1 text-xs text-muted-foreground">{note}</p> : null}
        </>
      )}
    </div>
  );
}
