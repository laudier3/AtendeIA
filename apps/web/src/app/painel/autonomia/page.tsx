// ─── Página de Autonomia da IA (Fase 5) ────────────────────────────
// Níveis ASSISTED/SEMI/AUTONOMOUS + limites + kill switch. O MESMO estado
// que o motor de execução lê (getEffectiveAutonomy) — uma fonte só.

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { getEffectiveAutonomy, countCommercialMessagesToday } from '@/lib/autonomy/autonomy';
import { AutonomyForm } from '@/components/painel/autonomy/autonomy-form';

export const metadata: Metadata = { title: 'Autonomia da IA' };
export const dynamic = 'force-dynamic';

export default async function AutonomiaPage() {
  const user = await requireTenantSession();
  if (!canManageTenant(user.tenant.role)) redirect('/painel');

  const autonomy = await getEffectiveAutonomy(user.tenant.id);
  const sentToday = await countCommercialMessagesToday(user.tenant.id);

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Autonomia da IA</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Defina o quanto a IA pode executar sozinha. Em TODOS os níveis, as mensagens continuam
          respeitando consentimento, opt-out, janela de 24h ou template aprovado e a cota do seu
          plano.
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          Mensagens automáticas hoje: {sentToday} de {autonomy.maxMessagesPerDay} permitida(s).
        </p>
      </section>

      <section
        aria-label="Configuração da autonomia"
        className="rounded-2xl border border-border/60 bg-card/60 p-5"
      >
        <AutonomyForm
          initial={{
            level: autonomy.level,
            enabled: autonomy.enabled,
            maxMessagesPerDay: autonomy.maxMessagesPerDay,
            allowedStart: autonomy.allowedHours.start,
            allowedEnd: autonomy.allowedHours.end,
            allowedWeekdays: autonomy.allowedHours.weekdays,
            killSwitchAt: autonomy.killSwitchAt,
          }}
        />
      </section>
    </div>
  );
}
