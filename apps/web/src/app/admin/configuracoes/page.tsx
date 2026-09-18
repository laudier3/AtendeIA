import { AffiliateSettingsForm } from '@/components/admin/admin-actions';
import { AdminPageHeader } from '@/components/admin/admin-ui';
import { listPlanCodes } from '@/lib/admin/admin-core';
import { formatPrice } from '@/lib/format';
import { getAffiliateSettings } from '@/lib/affiliate/settings';

export const metadata = { title: 'Configurações' };

/**
 * Configurações do programa de afiliados (spec §32): comissão, janela de
 * atribuição, saque mínimo, planos elegíveis e liga/desliga do programa.
 * Valores sempre lidos/gravados no backend — nunca calculados no frontend.
 */
export default async function AdminSettingsPage() {
  const [settings, planCodes] = await Promise.all([getAffiliateSettings(), listPlanCodes()]);

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Configurações"
        description="Regras do programa de afiliados — comissão por conversão, janela de atribuição, saque mínimo e planos elegíveis."
      />

      <AffiliateSettingsForm
        defaults={{
          programEnabled: settings.programEnabled,
          commissionAmountCents: settings.commissionAmountCents,
          attributionWindowDays: settings.attributionWindowDays,
          minimumPayoutCents: settings.minimumPayoutCents,
          eligiblePlanCodes: settings.eligiblePlanCodes,
        }}
      />

      <div className="rounded-2xl border border-border/60 bg-card/60 p-4 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">Valores atuais</p>
        <ul className="mt-1 space-y-0.5">
          <li>Comissão por conversão: {formatPrice(settings.commissionAmountCents)}</li>
          <li>Janela de atribuição: {settings.attributionWindowDays} dias</li>
          <li>Saque mínimo: {formatPrice(settings.minimumPayoutCents)}</li>
          <li>Planos elegíveis: {settings.eligiblePlanCodes.join(', ') || '—'}</li>
        </ul>
        <p className="mt-2">
          Códigos de plano válidos: {planCodes.join(', ') || 'nenhum plano cadastrado'}. Alterações
          de configuração são auditadas e nunca modificam assinaturas existentes.
        </p>
      </div>
    </div>
  );
}
