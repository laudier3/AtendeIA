import type { Metadata } from 'next';
import { Lock, UserRound } from 'lucide-react';
import { prisma } from '@smartatende/database';

import {
  ProfessionalsManager,
  type ProfessionalView as ManagerProfessionalView,
} from '@/components/painel/professionals-manager';
import { listProfessionalAccesses } from '@/lib/agenda/professional-access';
import { listProfessionalBlocks, listProfessionals } from '@/lib/agenda/professionals';
import { getAvailabilityWindows } from '@/lib/agenda/scheduling-core';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Profissionais — Agenda' };

/**
 * Profissionais: cadastro completo (foto, apresentação, contato, serviços,
 * duração padrão, intervalo, observações internas), grade própria
 * (fallback geral), bloqueios individuais e ativar/desativar sem perder
 * histórico. Edição restrita a Dono/Admin/Gerente.
 */
export default async function AgendaProfessionalsPage() {
  const user = await requireTenantSession();
  const tenantId = user.tenant.id;
  const canEdit = canManageTenant(user.tenant.role);

  const [professionals, services, accesses] = await Promise.all([
    listProfessionals(tenantId, { includeInactive: true }),
    prisma.service.findMany({
      where: { tenantId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, kind: true, category: true },
    }),
    listProfessionalAccesses(tenantId),
  ]);

  // Grade e bloqueios de cada profissional (paralelo — são poucos).
  const [professionalWindows, blocksByProfessional] = await Promise.all([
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
  const accessesById = Object.fromEntries(
    accesses.map((access) => [access.professionalId, access]),
  );

  return (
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
            Cada profissional pode ter grade, bloqueios, serviços e duração próprios. Desativar
            pausa novos agendamentos sem apagar o histórico.
          </p>
        </div>
      </div>
      <div className="mt-4">
        <ProfessionalsManager
          professionals={managerProfessionals}
          services={services}
          blocksByProfessional={blocksById}
          accessesByProfessional={accessesById}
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
  );
}
