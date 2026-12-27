import type { AppointmentStatusKey } from '@/lib/agenda/scheduling-core';

/**
 * Rótulos e cores de status compartilhados por todo o módulo de agenda
 * (dashboard, calendário, tabela e detalhe). Cores com contraste AAA no
 * badge: fundo claro + texto escuro próprio — o calendário usa o mesmo
 * par em versão sólida, sempre acompanhado de legenda acessível.
 */
export const STATUS_LABELS: Record<AppointmentStatusKey, string> = {
  PENDING: 'Pendente',
  CONFIRMED: 'Confirmado',
  IN_PROGRESS: 'Em andamento',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
  NO_SHOW: 'Não compareceu',
};

/** Classes do badge de status (fundo + texto + anel). */
export const STATUS_BADGE_CLASSES: Record<AppointmentStatusKey, string> = {
  PENDING: 'bg-amber-100 text-amber-900 ring-amber-300',
  CONFIRMED: 'bg-emerald-100 text-emerald-900 ring-emerald-300',
  IN_PROGRESS: 'bg-sky-100 text-sky-900 ring-sky-300',
  COMPLETED: 'bg-indigo-100 text-indigo-900 ring-indigo-300',
  CANCELLED: 'bg-rose-100 text-rose-900 ring-rose-300',
  NO_SHOW: 'bg-slate-200 text-slate-800 ring-slate-400',
};

/** Classes do ponto colorido do calendário (mesma cor do badge). */
export const STATUS_DOT_CLASSES: Record<AppointmentStatusKey, string> = {
  PENDING: 'bg-amber-400',
  CONFIRMED: 'bg-emerald-500',
  IN_PROGRESS: 'bg-sky-500',
  COMPLETED: 'bg-indigo-400',
  CANCELLED: 'bg-rose-400',
  NO_SHOW: 'bg-slate-400',
};

export const ORIGIN_LABELS: Record<string, string> = {
  AI: 'IA',
  PANEL: 'Painel',
  INTEGRATION: 'Integração',
  PUBLIC: 'Link público',
};

export function StatusBadge({ status }: { status: AppointmentStatusKey }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${STATUS_BADGE_CLASSES[status]}`}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

/** Legenda acessível das cores por status (para o calendário). */
export function StatusLegend() {
  const statuses = Object.keys(STATUS_LABELS) as AppointmentStatusKey[];
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-2" aria-label="Legenda de status">
      {statuses.map((status) => (
        <li key={status} className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            className={`inline-block size-2.5 rounded-full ${STATUS_DOT_CLASSES[status]}`}
            aria-hidden="true"
          />
          {STATUS_LABELS[status]}
        </li>
      ))}
    </ul>
  );
}
