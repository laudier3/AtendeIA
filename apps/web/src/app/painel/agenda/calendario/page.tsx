import type { Metadata } from 'next';
import { prisma } from '@smartatende/database';

import { CalendarView } from '@/components/painel/agenda/calendar-view';
import { listProfessionals } from '@/lib/agenda/professionals';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Calendário — Agenda' };

/**
 * Calendário de atendimentos (dia/semana/mês/lista): cores por status com
 * legenda, filtro por profissional, clique no evento → detalhe com
 * histórico e ações (status/remarcar/cancelar) e criação manual. Dados
 * via API do calendário — nada fake.
 */
export default async function AgendaCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ novo?: string }>;
}) {
  const user = await requireTenantSession();
  const tenantId = user.tenant.id;
  const params = await searchParams;

  const [professionals, services] = await Promise.all([
    listProfessionals(tenantId, { includeInactive: true }),
    prisma.service.findMany({
      where: { tenantId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    }),
  ]);

  return (
    <CalendarView
      professionals={professionals.map((professional) => ({
        id: professional.id,
        name: professional.name,
        avatarUrl: professional.avatarUrl,
        active: professional.active,
      }))}
      services={services}
      canEdit={canManageTenant(user.tenant.role)}
      initialOpen={params.novo === '1'}
    />
  );
}
