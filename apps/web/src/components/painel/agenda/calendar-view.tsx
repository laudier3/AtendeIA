'use client';

import { useCallback, useEffect, useState } from 'react';
import { CalendarPlus, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';

import { Button } from '@smartatende/ui';
import type { CalendarAppointmentView } from '@/lib/agenda/appointments';
import { formatBrazilDate, minutesToTimeLabel } from '@/lib/agenda/date-time';
import { AppointmentDetailPanel } from '@/components/painel/agenda/appointment-detail-panel';
import { AppointmentFormDialog } from '@/components/painel/agenda/appointment-form-dialog';
import { ProfessionalAvatar } from '@/components/painel/agenda/professional-avatar';
import { STATUS_DOT_CLASSES, STATUS_LABELS, StatusLegend } from '@/components/painel/agenda/status';
import type { BookingProfessionalOption, BookingServiceOption } from './appointment-form-dialog';

// ─── Datas civis 'YYYY-MM-DD' com aritmética UTC (sem fuso no client) ──

function parseDate(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1));
}

function toDateStr(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(dateStr: string, days: number): string {
  const date = parseDate(dateStr);
  date.setUTCDate(date.getUTCDate() + days);
  return toDateStr(date);
}

const WEEKDAY_LABELS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'] as const;
const MONTH_NAMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
] as const;

/** Segunda-feira… no Brasil a semana começa no domingo (como o JS). */
function startOfWeek(dateStr: string): string {
  const date = parseDate(dateStr);
  date.setUTCDate(date.getUTCDate() - date.getUTCDay());
  return toDateStr(date);
}

/** Grade do mês (semanas de domingo a sábado) com dias de fora do mês. */
function monthGrid(anchor: string): string[][] {
  const anchorDate = parseDate(anchor);
  const first = new Date(Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth(), 1));
  const gridStart = startOfWeek(toDateStr(first));
  const weeks: string[][] = [];
  let cursor = gridStart;
  for (let week = 0; week < 6; week++) {
    const days: string[] = [];
    for (let day = 0; day < 7; day++) {
      days.push(cursor);
      cursor = addDays(cursor, 1);
    }
    weeks.push(days);
  }
  return weeks;
}

/** Faixa de busca da API para cada visão. */
function fetchRange(view: string, anchor: string): { from: string; to: string } {
  if (view === 'month') {
    const anchorDate = parseDate(anchor);
    const first = toDateStr(
      new Date(Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth(), 1)),
    );
    const last = toDateStr(
      new Date(Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth() + 1, 0)),
    );
    return { from: first, to: last };
  }
  if (view === 'week') return { from: startOfWeek(anchor), to: addDays(startOfWeek(anchor), 6) };
  if (view === 'day') return { from: anchor, to: anchor };
  return { from: anchor, to: addDays(anchor, 13) }; // lista: 14 dias
}

type ViewMode = 'day' | 'week' | 'month' | 'list';

const VIEW_OPTIONS: { value: ViewMode; label: string }[] = [
  { value: 'month', label: 'Mês' },
  { value: 'week', label: 'Semana' },
  { value: 'day', label: 'Dia' },
  { value: 'list', label: 'Lista' },
];

const DAY_VIEW_HOURS = Array.from({ length: 14 }, (_, index) => 7 * 60 + index * 30); // 07:00–13:30

/**
 * Calendário de atendimentos: dia/semana/mês/lista com cores por status
 * (legenda acessível), filtro por profissional, clique no evento → painel
 * de detalhe (com status/remarcar/cancelar) e "Novo agendamento" manual.
 * Dados sempre da API — nenhuma data inventada no client.
 */
export function CalendarView({
  professionals,
  services,
  canEdit,
  initialOpen = false,
}: {
  professionals: readonly BookingProfessionalOption[];
  services: readonly BookingServiceOption[];
  canEdit: boolean;
  /** Abre o formulário de novo agendamento já no primeiro render
   * (ação rápida da visão geral: /painel/agenda/calendario?novo=1). */
  initialOpen?: boolean;
}) {
  const [view, setView] = useState<ViewMode>('month');
  const [anchor, setAnchor] = useState(() => toDateStr(new Date()));
  const [professionalId, setProfessionalId] = useState('');
  const [appointments, setAppointments] = useState<CalendarAppointmentView[]>([]);
  const [error, setError] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Form de novo agendamento: aberto + data inicial (clique em dia vazio
  // ou a ação rápida da visão geral via ?novo=1).
  const [formOpen, setFormOpen] = useState(initialOpen);
  const [formDate, setFormDate] = useState<string | undefined>(undefined);

  const { from, to } = fetchRange(view, anchor);

  const load = useCallback(() => {
    const params = new URLSearchParams({ from, to });
    if (professionalId) params.set('professionalId', professionalId);
    let alive = true;
    const controller = new AbortController();
    fetch(`/api/painel/agenda/calendar?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`calendar: ${response.status}`);
        const json = (await response.json()) as CalendarAppointmentView[];
        if (!alive) return;
        setAppointments(json);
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
  }, [from, to, professionalId]);

  useEffect(() => load(), [load, refreshKey]);

  const byDate = new Map<string, CalendarAppointmentView[]>();
  for (const appointment of appointments) {
    const list = byDate.get(appointment.date) ?? [];
    list.push(appointment);
    byDate.set(appointment.date, list);
  }

  const openNewForm = (date?: string) => {
    setFormDate(date);
    setFormOpen(true);
  };

  const headerLabel =
    view === 'month'
      ? `${MONTH_NAMES[parseDate(anchor).getUTCMonth()]} ${parseDate(anchor).getUTCFullYear()}`
      : view === 'week'
        ? `${formatBrazilDate(startOfWeek(anchor))} – ${formatBrazilDate(addDays(startOfWeek(anchor), 6))}`
        : view === 'day'
          ? formatBrazilDate(anchor)
          : `${formatBrazilDate(anchor)} – ${formatBrazilDate(addDays(anchor, 13))}`;

  const move = (direction: -1 | 1) => {
    if (view === 'month') {
      const date = parseDate(anchor);
      date.setUTCMonth(date.getUTCMonth() + direction, 1);
      setAnchor(toDateStr(date));
    } else if (view === 'week') {
      setAnchor((current) => addDays(current, 7 * direction));
    } else if (view === 'day') {
      setAnchor((current) => addDays(current, direction));
    } else {
      setAnchor((current) => addDays(current, 14 * direction));
    }
  };

  return (
    <div className="space-y-4">
      {/* Barra de ferramentas */}
      <section
        aria-label="Controles do calendário"
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card/60 p-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => move(-1)}
              aria-label={view === 'month' ? 'Mês anterior' : 'Período anterior'}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setAnchor(toDateStr(new Date()))}
            >
              Hoje
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => move(1)}
              aria-label={view === 'month' ? 'Próximo mês' : 'Próximo período'}
            >
              <ChevronRight className="size-4" aria-hidden="true" />
            </Button>
          </div>
          <p className="text-sm font-semibold tracking-tight">{headerLabel}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex rounded-lg border border-border p-0.5"
            role="group"
            aria-label="Visão do calendário"
          >
            {VIEW_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setView(option.value)}
                aria-pressed={view === option.value}
                className={`rounded-md px-2.5 py-1 text-sm font-medium transition-colors ${
                  view === option.value
                    ? 'bg-primary/15 text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <select
            value={professionalId}
            onChange={(event) => setProfessionalId(event.target.value)}
            aria-label="Filtrar por profissional"
            className="h-9 rounded-lg border border-border bg-input/40 px-2 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30"
          >
            <option value="">Todos os profissionais</option>
            {professionals.map((professional) => (
              <option key={professional.id} value={professional.id}>
                {professional.name}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            onClick={() => setRefreshKey((key) => key + 1)}
            variant="ghost"
            aria-label="Atualizar"
          >
            <RefreshCw className="size-4" aria-hidden="true" />
          </Button>
          {canEdit ? (
            <Button type="button" size="sm" onClick={() => openNewForm()}>
              <CalendarPlus className="size-4" data-icon="inline-start" aria-hidden="true" />
              Novo agendamento
            </Button>
          ) : null}
        </div>
      </section>

      {error ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          Não foi possível carregar o calendário. Tente atualizar.
        </p>
      ) : null}

      {/* Legenda de status (acessível: ponto + texto, não só cor) */}
      <div className="rounded-2xl border border-border/60 bg-card/60 p-3">
        <StatusLegend />
      </div>

      {/* Corpo por visão */}
      {view === 'month' ? (
        <MonthGrid
          weeks={monthGrid(anchor)}
          anchorMonth={parseDate(anchor).getUTCMonth()}
          byDate={byDate}
          onSelectAppointment={setSelectedId}
          onPickDay={(date) => openNewForm(date)}
          canEdit={canEdit}
        />
      ) : view === 'week' ? (
        <WeekGrid
          from={from}
          byDate={byDate}
          onSelectAppointment={setSelectedId}
          canEdit={canEdit}
        />
      ) : view === 'day' ? (
        <DayGrid
          date={anchor}
          byDate={byDate}
          onSelectAppointment={setSelectedId}
          canEdit={canEdit}
        />
      ) : (
        <ListView
          from={from}
          to={to}
          appointments={appointments}
          onSelectAppointment={setSelectedId}
        />
      )}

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
        key={formDate ?? 'new'}
        open={formOpen}
        onOpenChange={setFormOpen}
        onChanged={() => setRefreshKey((key) => key + 1)}
        services={services}
        professionals={professionals}
        {...(formDate ? { initialDate: formDate } : {})}
      />
    </div>
  );
}

/** Chip de evento do calendário — cor sólida do status + nome + hora. */
function EventChip({
  appointment,
  compact,
  onClick,
}: {
  appointment: CalendarAppointmentView;
  compact?: boolean;
  onClick: () => void;
}) {
  const canceled = appointment.status === 'CANCELLED';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${appointment.clientLabel}, ${minutesToTimeLabel(appointment.startMinutes)}, ${STATUS_LABELS[appointment.status]}`}
      className={`block w-full truncate rounded-md px-1.5 py-0.5 text-left text-[11px] font-medium leading-tight text-white transition-opacity hover:opacity-80 ${
        STATUS_DOT_CLASSES[appointment.status]
      } ${canceled ? 'opacity-60 line-through' : ''}`}
    >
      {!compact ? `${minutesToTimeLabel(appointment.startMinutes)} ` : ''}
      {appointment.clientLabel}
    </button>
  );
}

function MonthGrid({
  weeks,
  anchorMonth,
  byDate,
  onSelectAppointment,
  onPickDay,
  canEdit,
}: {
  weeks: string[][];
  anchorMonth: number;
  byDate: Map<string, CalendarAppointmentView[]>;
  onSelectAppointment: (id: string) => void;
  onPickDay: (date: string) => void;
  canEdit: boolean;
}) {
  return (
    <section
      aria-label="Calendário mensal"
      className="overflow-x-auto rounded-2xl border border-border/60 bg-card/60 p-3"
    >
      <div className="grid min-w-[56rem] grid-cols-7 gap-1">
        {WEEKDAY_LABELS.map((label) => (
          <p
            key={label}
            className="py-1 text-center text-xs font-semibold uppercase text-muted-foreground"
          >
            {label}
          </p>
        ))}
        {weeks.flat().map((date) => {
          const inMonth = parseDate(date).getUTCMonth() === anchorMonth;
          const events = (byDate.get(date) ?? []).sort((a, b) => a.startMinutes - b.startMinutes);
          return (
            <div
              key={date}
              className={`min-h-24 rounded-lg border p-1 ${
                inMonth
                  ? 'border-border/60 bg-background/40'
                  : 'border-transparent bg-background/20'
              }`}
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  disabled={!canEdit}
                  onClick={() => onPickDay(date)}
                  className={`size-6 rounded-md text-xs font-medium tabular-nums ${
                    inMonth
                      ? canEdit
                        ? 'text-foreground hover:bg-primary/15'
                        : 'text-foreground'
                      : 'text-muted-foreground/50'
                  }`}
                  aria-label={`Novo agendamento em ${formatBrazilDate(date)}`}
                >
                  {parseDate(date).getUTCDate()}
                </button>
              </div>
              <div className="mt-0.5 space-y-0.5">
                {events.slice(0, 3).map((appointment) => (
                  <EventChip
                    key={appointment.id}
                    appointment={appointment}
                    compact
                    onClick={() => onSelectAppointment(appointment.id)}
                  />
                ))}
                {events.length > 3 ? (
                  <p className="px-1.5 text-[11px] text-muted-foreground">
                    +{events.length - 3} agendamento{events.length - 3 > 1 ? 's' : ''}
                  </p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function WeekGrid({
  from,
  byDate,
  onSelectAppointment,
  canEdit,
}: {
  from: string;
  byDate: Map<string, CalendarAppointmentView[]>;
  onSelectAppointment: (id: string) => void;
  canEdit: boolean;
}) {
  return (
    <section
      aria-label="Calendário semanal"
      className="overflow-x-auto rounded-2xl border border-border/60 bg-card/60 p-3"
    >
      <div className="grid min-w-[56rem] grid-cols-7 gap-1">
        {Array.from({ length: 7 }, (_, index) => {
          const date = addDays(from, index);
          const events = (byDate.get(date) ?? []).sort((a, b) => a.startMinutes - b.startMinutes);
          return (
            <div key={date} className="rounded-lg border border-border/60 bg-background/40 p-2">
              <p className="text-center text-xs font-semibold uppercase text-muted-foreground">
                {WEEKDAY_LABELS[parseDate(date).getUTCDay()]}
              </p>
              <p className="mb-2 text-center text-xs tabular-nums text-muted-foreground">
                {formatBrazilDate(date)}
              </p>
              <div className="space-y-0.5">
                {events.map((appointment) => (
                  <EventChip
                    key={appointment.id}
                    appointment={appointment}
                    onClick={() => onSelectAppointment(appointment.id)}
                  />
                ))}
                {events.length === 0 && canEdit ? (
                  <p className="text-center text-[11px] text-muted-foreground/60">Livre</p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function DayGrid({
  date,
  byDate,
  onSelectAppointment,
  canEdit,
}: {
  date: string;
  byDate: Map<string, CalendarAppointmentView[]>;
  onSelectAppointment: (id: string) => void;
  canEdit: boolean;
}) {
  const events = (byDate.get(date) ?? []).sort((a, b) => a.startMinutes - b.startMinutes);
  return (
    <section
      aria-label="Calendário do dia"
      className="rounded-2xl border border-border/60 bg-card/60 p-4"
    >
      <p className="text-sm font-semibold tracking-tight">
        {formatBrazilDate(date)} · {events.length} agendamento{events.length === 1 ? '' : 's'}
      </p>
      <ul className="mt-3 space-y-1.5">
        {DAY_VIEW_HOURS.map((startMinutes) => {
          const atTime = events.filter((appointment) => appointment.startMinutes === startMinutes);
          return (
            <li
              key={startMinutes}
              className="flex min-h-9 items-start gap-3 border-t border-border/40 pt-1.5"
            >
              <span className="w-12 shrink-0 pt-0.5 text-right text-xs tabular-nums text-muted-foreground">
                {minutesToTimeLabel(startMinutes)}
              </span>
              <div className="flex flex-1 flex-wrap gap-1">
                {atTime.map((appointment) => (
                  <EventChip
                    key={appointment.id}
                    appointment={appointment}
                    onClick={() => onSelectAppointment(appointment.id)}
                  />
                ))}
                {atTime.length === 0 && canEdit ? (
                  <span className="text-xs text-muted-foreground/40">—</span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {events.some(
        (appointment) =>
          appointment.startMinutes >= DAY_VIEW_HOURS[DAY_VIEW_HOURS.length - 1]! + 30,
      ) ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Agendamentos fora de 07:00–13:30 aparecem abaixo:
        </p>
      ) : null}
      <ul className="space-y-1">
        {events
          .filter(
            (appointment) =>
              appointment.startMinutes >= DAY_VIEW_HOURS[DAY_VIEW_HOURS.length - 1]! + 30,
          )
          .map((appointment) => (
            <li key={appointment.id}>
              <EventChip
                appointment={appointment}
                onClick={() => onSelectAppointment(appointment.id)}
              />
            </li>
          ))}
      </ul>
    </section>
  );
}

function ListView({
  from,
  to,
  appointments,
  onSelectAppointment,
}: {
  from: string;
  to: string;
  appointments: CalendarAppointmentView[];
  onSelectAppointment: (id: string) => void;
}) {
  const sorted = [...appointments].sort(
    (a, b) => a.date.localeCompare(b.date) || a.startMinutes - b.startMinutes,
  );
  return (
    <section
      aria-label="Lista de agendamentos do período"
      className="rounded-2xl border border-border/60 bg-card/60 p-4"
    >
      <p className="text-sm font-semibold tracking-tight">
        {formatBrazilDate(from)} – {formatBrazilDate(to)} · {sorted.length} agendamento
        {sorted.length === 1 ? '' : 's'}
      </p>
      {sorted.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Nenhum agendamento no período.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-border/60">
          {sorted.map((appointment) => (
            <li key={appointment.id}>
              <button
                type="button"
                onClick={() => onSelectAppointment(appointment.id)}
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left"
              >
                <span className="w-24 shrink-0 text-xs tabular-nums text-muted-foreground">
                  {formatBrazilDate(appointment.date)}
                </span>
                <span className="w-14 shrink-0 text-sm font-medium tabular-nums">
                  {minutesToTimeLabel(appointment.startMinutes)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">
                  {appointment.clientLabel}
                  {appointment.serviceName ? ` — ${appointment.serviceName}` : ''}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {appointment.professionalName ? (
                    <>
                      <ProfessionalAvatar
                        avatarUrl={appointment.professionalAvatarUrl}
                        name={appointment.professionalName}
                        className="size-5 shrink-0 rounded-md text-[8px]"
                      />
                      {appointment.professionalName}
                    </>
                  ) : (
                    'Sem profissional'
                  )}
                </span>
                <span
                  className={`inline-block size-2.5 shrink-0 rounded-full ${STATUS_DOT_CLASSES[appointment.status]}`}
                  aria-hidden="true"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
