import type { Metadata } from 'next';

import { AppointmentCard } from '@/components/profissional/appointment-card';
import { ProfessionalRealtimeRefetch } from '@/components/profissional/professional-realtime-refetch';
import {
  brazilCivilToday,
  getActiveProfessionalAccessByUser,
  listProfessionalAppointments,
} from '@/lib/agenda/professional-access';
import { getCurrentUser } from '@/lib/auth';

export const metadata: Metadata = { title: 'Hoje' };

/**
 * Hoje: agenda do dia + próximos atendimentos (mesma fonte de dados da
 * agenda principal — nunca uma cópia). Escopado por tenant+profissional
 * do ACESSO da sessão (anti-IDOR estrutural).
 */
export default async function ProfessionalTodayPage() {
  const user = await getCurrentUser();
  const access = user ? await getActiveProfessionalAccessByUser(user.id) : null;
  if (!access) return null; // layout já decidiu o gate

  const today = brazilCivilToday();
  const [todays, upcoming] = await Promise.all([
    listProfessionalAppointments(access.tenantId, access.professionalId, {
      from: today,
      to: today,
    }),
    listProfessionalAppointments(access.tenantId, access.professionalId, { from: today }),
  ]);

  const upcomingOnly = upcoming.filter((appointment) => appointment.date !== today);

  return (
    <section aria-label="Agenda de hoje" className="space-y-6">
      <ProfessionalRealtimeRefetch />
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Hoje</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {new Date(`${today}T12:00:00`).toLocaleDateString('pt-BR', {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          })}{' '}
          · {todays.length} atendimento(s) no dia
        </p>
      </header>

      <div>
        <h2 className="mb-3 text-sm font-semibold tracking-tight">Agenda do dia</h2>
        {todays.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
            Nenhum atendimento marcado para hoje.
          </p>
        ) : (
          <ul className="space-y-2">
            {todays.map((appointment) => (
              <li key={appointment.id}>
                <AppointmentCard appointment={appointment} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h2 className="mb-3 text-sm font-semibold tracking-tight">Próximos atendimentos</h2>
        {upcomingOnly.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
            Nada marcado nos próximos dias.
          </p>
        ) : (
          <ul className="space-y-2">
            {upcomingOnly.slice(0, 30).map((appointment) => (
              <li key={appointment.id}>
                <AppointmentCard appointment={appointment} showDate />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
