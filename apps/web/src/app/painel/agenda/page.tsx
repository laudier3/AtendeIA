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

  const [professionals, services] = await Promise.all([
    listProfessionals(tenantId, { includeInactive: true }),
    prisma.service.findMany({
      where: { tenantId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    }),
  ]);

  return (
    <OverviewDashboard
      professionals={professionals.map((professional) => ({
        id: professional.id,
        name: professional.name,
      }))}
      services={services}
    />
  );
}
