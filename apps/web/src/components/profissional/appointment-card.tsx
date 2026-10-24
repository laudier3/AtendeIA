import Link from 'next/link';
import { Badge, cn } from '@smartatende/ui';
import type { ProfessionalAppointmentView } from '@/lib/agenda/professional-access';

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Aguardando confirmação',
  CONFIRMED: 'Confirmado',
  IN_PROGRESS: 'Em andamento',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
  NO_SHOW: 'Não compareceu',
};

const STATUS_CLASS: Record<string, string> = {
  PENDING: 'bg-amber-500/10 text-amber-700 ring-amber-500/20 dark:text-amber-400',
  CONFIRMED: 'bg-sky-500/10 text-sky-700 ring-sky-500/20 dark:text-sky-400',
  IN_PROGRESS: 'bg-violet-500/10 text-violet-700 ring-violet-500/20 dark:text-violet-400',
  COMPLETED: 'bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-400',
  CANCELLED: 'bg-muted text-muted-foreground',
  NO_SHOW: 'bg-rose-500/10 text-rose-700 ring-rose-500/20 dark:text-rose-400',
};

export function formatMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Cartão de atendimento (lista de Hoje/Calendário) — dados mínimos
 * necessários, sem observações internas (detalhe tem regra própria). */
export function AppointmentCard({
  appointment,
  showDate = false,
}: {
  appointment: ProfessionalAppointmentView;
  showDate?: boolean;
}) {
  const done =
    appointment.status === 'COMPLETED' ||
    appointment.status === 'CANCELLED' ||
    appointment.status === 'NO_SHOW';
  return (
    <Link
      href={`/profissional/atendimentos/${appointment.id}`}
      className={cn(
        'flex items-center gap-3 rounded-2xl border border-border/60 bg-card/60 p-3 transition-colors hover:border-primary/40',
        done && 'opacity-70',
      )}
    >
      <div className="w-20 shrink-0 text-center">
        {showDate ? (
          <span className="block text-xs font-semibold text-foreground">
            {new Date(`${appointment.date}T12:00:00`).toLocaleDateString('pt-BR', {
              day: '2-digit',
              month: '2-digit',
            })}
          </span>
        ) : null}
        <span className="block text-sm font-bold tabular-nums text-foreground">
          {formatMinutes(appointment.startMinutes)}
        </span>
        <span className="block text-[11px] text-muted-foreground">
          {appointment.durationMinutes} min
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-foreground">{appointment.clientName}</p>
        <p className="truncate text-xs text-muted-foreground">
          {appointment.serviceName ?? 'Sem procedimento'}{' '}
          {appointment.clientPhone ? `· ${appointment.clientPhone}` : ''}
        </p>
      </div>
      <Badge
        className={cn(
          'shrink-0 ring-1',
          STATUS_CLASS[appointment.status] ?? STATUS_CLASS.CONFIRMED,
        )}
      >
        {STATUS_LABELS[appointment.status] ?? appointment.status}
      </Badge>
    </Link>
  );
}
