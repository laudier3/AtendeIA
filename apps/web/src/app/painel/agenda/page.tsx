import type { Metadata } from 'next';
import { prisma } from '@smartatende/database';

import { OverviewDashboard } from '@/components/painel/agenda/overview-dashboard';
import { listProfessionals } from '@/lib/agenda/professionals';
import { requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Agenda' };

/**
 * Visão geral da agenda: indicadores REAIS (agendamentos, pendências,
 * cancelamentos, ocupação e próximos 7 dias) com filtros por período,
 * profissional, serviço e status — tudo calculado no servidor (a página
 * só entrega as opções dos filtros; os números vêm da API do overview).
 */
export default async function AgendaOverviewPage() {
  const user = await requireTenantSession();
  const tenantId = user.tenant.id;

  const [professionals, services, checklist] = await Promise.all([
    listProfessionals(tenantId, { includeInactive: true }),
    prisma.service.findMany({
      where: { tenantId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, kind: true },
    }),
    Promise.all([
      // "Horários definidos" vale para QUALQUER grade do tenant: geral OU
      // por profissional (o link público funciona com grade individual).
      prisma.availabilityWindow.count({ where: { tenantId } }),
      prisma.whatsAppConnection.count({ where: { tenantId } }),
      prisma.evolutionInstance.count({ where: { tenantId } }),
      prisma.appointment.count({ where: { tenantId } }),
    ]).then(([windows, metaConnections, evolutionInstances, appointments]) => ({
      hasSchedule: windows > 0,
      hasWhatsApp: metaConnections + evolutionInstances > 0,
      hasAppointments: appointments > 0,
    })),
  ]);

  return (
    <OverviewDashboard
      professionals={professionals.map((professional) => ({
        id: professional.id,
        name: professional.name,
      }))}
      services={services}
      checklist={{
        slug: user.tenant.slug,
        hasWhatsApp: checklist.hasWhatsApp,
        serviceCount: services.filter((service) => service.kind !== 'PRODUCT').length,
        professionalCount: professionals.filter((professional) => professional.active).length,
        hasSchedule: checklist.hasSchedule,
        hasAppointments: checklist.hasAppointments,
      }}
    />
  );
}
