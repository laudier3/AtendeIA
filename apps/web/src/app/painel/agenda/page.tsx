import type { Metadata } from 'next';
import { CalendarDays, CalendarPlus, Lock, UserRound } from 'lucide-react';
import { prisma } from '@smartatende/database';

import { AvailabilityForm } from '@/components/painel/availability-form';
import { BookAppointmentForm } from '@/components/painel/book-appointment-form';
import { CancelAppointmentButton } from '@/components/painel/cancel-appointment-button';
import {
  ProfessionalsManager,
  type ProfessionalView as ManagerProfessionalView,
} from '@/components/painel/professionals-manager';
import { listProfessionalBlocks, listProfessionals } from '@/lib/agenda/professionals';
import {
  formatBrazilDate,
  getAvailabilityWindows,
  getUpcomingAppointments,
  minutesToTimeLabel,
  WEEKDAY_LABELS_PT,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Agenda' };

/**
 * Agenda (grade semanal + profissionais + agendamentos): o dono define os
 * horários que a IA pode oferecer (grade recorrente, slots de 30 min,
 * fuso de Brasília) e vê/cancela os agendamentos feitos pela IA — o sino
 * notifica cada um. Feature 5: cadastro de profissionais com grade e
 * bloqueios próprios e agendamento manual. Edição restrita a
 * Dono/Admin/Gerente (mesmo gate dos dados da empresa); a lista de
 * agendamentos é visível para todos os papéis.
 */
export default async function AgendaPage() {
  const user = await requireTenantSession();
  const canEdit = canManageTenant(user.tenant.role);
  const tenantId = user.tenant.id;

  const [windows, appointments, professionals] = await Promise.all([
    getAvailabilityWindows(tenantId),
    getUpcomingAppointments(tenantId),
    listProfessionals(tenantId, { includeInactive: true }),
  ]);

  // Grade e bloqueios de cada profissional (paralelo — são poucos).
  const [professionalWindows, blocksByProfessional, services] = await Promise.all([
    Promise.all(
      professionals.map(async (professional) => ({
        id: professional.id,
        windows: await getAvailabilityWindows(tenantId, professional.id),
      })),
    ),
    Promise.all(
      professionals.map(async (professional) => ({
        id: professional.id,
        blocks: await listProfessionalBlocks(tenantId, professional.id),
      })),
    ),
    prisma.service.findMany({
      where: { tenantId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    }),
  ]);

  const managerProfessionals: ManagerProfessionalView[] = professionals.map((professional) => ({
    ...professional,
    windows: professionalWindows.find((row) => row.id === professional.id)?.windows ?? [],
  }));
  const blocksById: Record<
    string,
    readonly {
      id: string;
      date: string;
      startMinutes: number | null;
      endMinutes: number | null;
      reason: string | null;
    }[]
  > = Object.fromEntries(blocksByProfessional.map((row) => [row.id, row.blocks]));

  const activeProfessionals = professionals.filter((professional) => professional.active);

  return (
    <div className="space-y-4">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Agenda</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Horários que a IA oferece aos clientes no WhatsApp — agendamento confirmado na hora, em
          blocos de 30 minutos no fuso de Brasília.
        </p>
      </section>

      <section
        aria-label="Horários disponíveis"
        className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <CalendarDays className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold tracking-tight">Grade semanal</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Para cada dia, informe as janelas de atendimento. A IA consulta esta grade antes de
              oferecer qualquer horário e nunca inventa um fora dela.
              {activeProfessionals.length > 0
                ? ' Profissionais com grade própria atendem pela grade deles.'
                : ''}
            </p>
          </div>
        </div>
        <div className="mt-4">
          <AvailabilityForm initial={windows} />
          {!canEdit && (
            <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Lock className="size-3.5" aria-hidden="true" />
              Apenas Dono, Admin e Gerente podem alterar a grade de horários.
            </p>
          )}
        </div>
      </section>

      <section
        aria-label="Profissionais"
        className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <UserRound className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold tracking-tight">Profissionais</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Cada profissional pode ter grade, bloqueios e serviços próprios. Desativar pausa novos
              agendamentos sem apagar o histórico.
            </p>
          </div>
        </div>
        <div className="mt-4">
          <ProfessionalsManager
            professionals={managerProfessionals}
            services={services}
            blocksByProfessional={blocksById}
            canEdit={canEdit}
          />
          {!canEdit && (
            <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Lock className="size-3.5" aria-hidden="true" />
              Apenas Dono, Admin e Gerente podem gerenciar profissionais.
            </p>
          )}
        </div>
      </section>

      <section
        aria-label="Agendar manualmente"
        className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <CalendarPlus className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold tracking-tight">Agendar manualmente</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Marque um horário direto no painel (telefone, balcão) — as mesmas regras da IA valem:
              grade, bloqueios e serviços do profissional.
            </p>
          </div>
        </div>
        <div className="mt-4">
          <BookAppointmentForm services={services} professionals={activeProfessionals} />
        </div>
      </section>

      <section
        aria-label="Agendamentos"
        className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
      >
        <h3 className="text-base font-semibold tracking-tight">Agendamentos</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Horários marcados pela IA ou manualmente. Cancelar libera o horário para outro cliente.
        </p>

        {appointments.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            Nenhum agendamento futuro. Quando um cliente marcar com a IA, o agendamento aparece aqui
            e no sino.
          </p>
        ) : (
          <ul className="mt-4 space-y-2">
            {appointments.map((appointment) => (
              <li
                key={appointment.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {WEEKDAY_LABELS_PT[weekdayOfDate(appointment.date)]},{' '}
                    {formatBrazilDate(appointment.date)} às{' '}
                    {minutesToTimeLabel(appointment.startMinutes)}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {appointment.contactName ?? appointment.notes ?? 'Cliente'}
                    {appointment.serviceName ? ` — ${appointment.serviceName}` : ''}
                    {appointment.professionalName ? ` com ${appointment.professionalName}` : ''}
                  </p>
                </div>
                <CancelAppointmentButton appointmentId={appointment.id} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
