import type { Metadata } from 'next';

import { AppointmentCard } from '@/components/profissional/appointment-card';
import {
  brazilCivilToday,
  getActiveProfessionalAccessByUser,
  listProfessionalAppointments,
} from '@/lib/agenda/professional-access';
import { getCurrentUser } from '@/lib/auth';

export const metadata: Metadata = { title: 'Calendário' };

/** +30 dias a partir de hoje, em datas civis de Brasília. */
function nextThirtyDays(from: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${from}T12:00:00`);
  for (let i = 0; i < 30; i += 1) {
    const y = cursor.getFullYear();
    const m = String(cursor.getMonth() + 1).padStart(2, '0');
    const d = String(cursor.getDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

/**
 * Calendário: próximos 30 dias agrupados por data, com a lista de
 * clientes agendados em cada dia (mesma fonte da agenda principal).
 */
export default async function ProfessionalCalendarPage() {
  const user = await getCurrentUser();
  const access = user ? await getActiveProfessionalAccessByUser(user.id) : null;
  if (!access) return null;

  const today = brazilCivilToday();
  const dates = nextThirtyDays(today);
  const from = dates[0] ?? today;
  const to = dates[dates.length - 1] ?? from;
  const appointments = await listProfessionalAppointments(access.tenantId, access.professionalId, {
    from,
    to,
  });

  const byDate = new Map<string, typeof appointments>();
  for (const appointment of appointments) {
    const list = byDate.get(appointment.date) ?? [];
    list.push(appointment);
    byDate.set(appointment.date, list);
  }

  return (
    <section aria-label="Calendário" className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Calendário</h1>
        <p className="mt-1 text-sm text-muted-foreground">Próximos 30 dias da sua agenda.</p>
      </header>

      {dates.map((date) => {
        const items = byDate.get(date) ?? [];
        if (items.length === 0) return null;
        const weekday = new Date(`${date}T12:00:00`).toLocaleDateString('pt-BR', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        });
        return (
          <div key={date}>
            <h2 className="mb-3 text-sm font-semibold capitalize tracking-tight">{weekday}</h2>
            <ul className="space-y-2">
              {items.map((appointment) => (
                <li key={appointment.id}>
                  <AppointmentCard appointment={appointment} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      {appointments.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
          Nenhum atendimento nos próximos 30 dias.
        </p>
      ) : null}
    </section>
  );
}
