import type { Metadata } from 'next';
import { CalendarDays, Lock } from 'lucide-react';

import { AvailabilityForm } from '@/components/painel/availability-form';
import { TenantBlocks } from '@/components/painel/agenda/tenant-blocks';
import { listProfessionals, listTenantBlocks } from '@/lib/agenda/professionals';
import { getAvailabilityWindows } from '@/lib/agenda/scheduling-core';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Disponibilidade — Agenda' };

/**
 * Disponibilidade e horários: grade semanal GERAL (fallback quando o
 * profissional não tem grade própria) e bloqueios da EMPRESA (feriados —
 * valem para todos). Grades e bloqueios por profissional ficam na subaba
 * Profissionais. A IA consulta exatamente estas regras antes de oferecer
 * qualquer horário no WhatsApp.
 */
export default async function AgendaAvailabilityPage() {
  const user = await requireTenantSession();
  const tenantId = user.tenant.id;
  const canEdit = canManageTenant(user.tenant.role);

  const [windows, blocks, professionals] = await Promise.all([
    getAvailabilityWindows(tenantId),
    listTenantBlocks(tenantId),
    listProfessionals(tenantId, { includeInactive: false }),
  ]);

  return (
    <div className="space-y-4">
      <section
        aria-label="Horários disponíveis"
        className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <CalendarDays className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold tracking-tight">Grade semanal geral</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Para cada dia, informe as janelas de atendimento. A IA consulta esta grade antes de
              oferecer qualquer horário e nunca inventa um fora dela.
              {professionals.length > 0
                ? ' Profissionais com grade própria atendem pela grade deles (subaba Profissionais).'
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
        aria-label="Bloqueios da empresa"
        className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
      >
        <h3 className="text-base font-semibold tracking-tight">Bloqueios da empresa</h3>
        <p className="mb-4 mt-1 text-sm text-muted-foreground">
          Feriados e folgas gerais — impedem agendamento para TODOS (a IA também respeita). A lib
          recusa um bloqueio que invalidaria um agendamento já marcado.
        </p>
        <TenantBlocks blocks={blocks} canEdit={canEdit} />
      </section>
    </div>
  );
}
