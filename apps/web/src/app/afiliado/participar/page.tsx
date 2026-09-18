import { redirect } from 'next/navigation';

import { JoinAffiliateButton } from '@/components/afiliado/affiliate-actions';
import { getCurrentUser } from '@/lib/auth';
import { getAffiliateByUserId } from '@/lib/affiliate/affiliate-core';
import { getAffiliateSettings } from '@/lib/affiliate/settings';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Participar' };

/**
 * Página de entrada no programa (spec §22): quem ainda não é afiliado vê
 * as regras e o botão que gera o código no SERVIDOR (nunca sequencial).
 * Quem já é afiliado é redirecionado à visão geral.
 */
export default async function AffiliateJoinPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');

  const affiliate = await getAffiliateByUserId(user.id);
  if (affiliate) redirect('/afiliado');

  const settings = await getAffiliateSettings();

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Programa de afiliados</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Indique a smartatende e ganhe {formatPrice(settings.commissionAmountCents)} por cada
          cliente que assinar um plano elegível.
        </p>
      </section>

      <section className="max-w-2xl space-y-4 rounded-2xl border border-border/60 bg-card/60 p-5">
        <h3 className="text-sm font-semibold">Como funciona</h3>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>Você recebe um link único e seguro com o seu código.</li>
          <li>Quem clicar no seu link e se cadastrar vira sua indicação.</li>
          <li>A indicação vale por {settings.attributionWindowDays} dias a partir do clique.</li>
          <li>
            Quando o indicado assina um plano elegível ({settings.eligiblePlanCodes.join(', ')}),
            sua comissão de {formatPrice(settings.commissionAmountCents)} é gerada.
          </li>
          <li>
            Você acompanha tudo aqui e solicita o saque quando o saldo atingir o mínimo de{' '}
            {formatPrice(settings.minimumPayoutCents)}.
          </li>
        </ol>
        <JoinAffiliateButton />
      </section>
    </div>
  );
}
