import type { Metadata } from 'next';
import { Settings2 } from 'lucide-react';

import { SettingsForm } from '@/components/painel/agenda/settings-form';
import { readAgendaSettings } from '@/lib/agenda/scheduling-core';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Configurações — Agenda' };

/**
 * Configurações da agenda (regras globais): duração padrão, intervalo,
 * antecedência mínima, horizonte máximo, confirmação pelo cliente,
 * permissões da IA e mensagens. A IA lê a MESMA linha ao agendar — as
 * regras valem para o painel e para o WhatsApp ao mesmo tempo.
 */
export default async function AgendaSettingsPage() {
  const user = await requireTenantSession();
  const settings = await readAgendaSettings(user.tenant.id);

  return (
    <section
      aria-label="Configurações da agenda"
      className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
          <Settings2 className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold tracking-tight">Configurações da agenda</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Regras globais — o painel e a IA usam as mesmas, na hora. Fuso fixo de Brasília
            (America/Sao_Paulo).
          </p>
        </div>
      </div>
      <div className="mt-4">
        <SettingsForm settings={settings} canEdit={canManageTenant(user.tenant.role)} />
      </div>
    </section>
  );
}
