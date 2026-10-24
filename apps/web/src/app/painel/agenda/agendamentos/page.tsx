import type { Metadata } from 'next';
import { prisma } from '@smartatende/database';

import { AppointmentTable } from '@/components/painel/agenda/appointment-table';
import { listProfessionals } from '@/lib/agenda/professionals';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Agendamentos — Agenda' };

/**
 * Agendamentos: tabela com busca, filtros (status/profissional/período),
 * ordenação e paginação; clique na linha abre o detalhe com histórico de
 * mudanças e ações (status/remarcar/cancelar para quem pode gerenciar).
 * Inclui cancelados (cancelamento é suave — histórico preservado).
 */
export default async function AgendaAppointmentsPage() {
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
    <AppointmentTable
      professionals={professionals.map((professional) => ({
        id: professional.id,
        name: professional.name,
        avatarUrl: professional.avatarUrl,
        active: professional.active,
      }))}
      services={services}
      canEdit={canManageTenant(user.tenant.role)}
    />
  );
}
