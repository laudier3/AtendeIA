import { headers } from 'next/headers';

import { CopyLinkButton } from '@/components/afiliado/affiliate-actions';
import { AdminBadge } from '@/components/admin/admin-ui';
import { getAffiliateDashboardData } from '@/lib/affiliate/affiliate-core';
import { requireAffiliatePage } from '@/lib/affiliate/page-guard';
import { getAffiliateBalance } from '@/lib/affiliate/payout-core';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Visão geral' };

/** Origem pública derivada do Host da requisição (com fallback do .env). */
async function publicOrigin(): Promise<string> {
  const list = await headers();
  const host = list.get('x-forwarded-host') ?? list.get('host') ?? '';
  if (host) {
    const proto = host.startsWith('localhost') || /^\d/.test(host) ? 'http' : 'https';
    return `${proto}://${host}`;
  }
  return process.env.APP_URL ?? 'http://localhost:3100';
}

/**
 * Visão geral do afiliado (spec §22): saldo disponível/pendente/pago,
 * cliques, indicações e conversões + link público com botão de copiar.
 * Todos os números são agregados NO SERVIDOR escopados pela sessão.
 */
export default async function AffiliateOverviewPage() {
  const { affiliate } = await requireAffiliatePage();
  const [data, balanceCents, origin] = await Promise.all([
    getAffiliateDashboardData(affiliate.id),
    getAffiliateBalance(affiliate.id),
    publicOrigin(),
  ]);

  const link = `${origin}/indicacao/${affiliate.code}`;

  const cards = [
    { label: 'Saldo disponível', value: formatPrice(balanceCents) },
    { label: 'Ganhos pendentes', value: formatPrice(data.pendingCents) },
    { label: 'Total já pago', value: formatPrice(data.paidCents) },
    { label: 'Cliques no seu link', value: String(data.clicks) },
    { label: 'Indicações', value: String(data.referrals) },
    { label: 'Convertidas', value: String(data.converted) },
  ] as const;

  return (
    <div className="space-y-5">
      <section aria-label="Título" className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Visão geral</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Seus ganhos e o link que indica novos clientes para a smartatende.
          </p>
        </div>
        {affiliate.status === 'ACTIVE' ? (
          <AdminBadge variant="default">Programa ativo</AdminBadge>
        ) : (
          <AdminBadge variant="secondary">Programa desativado</AdminBadge>
        )}
      </section>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((card) => (
          <div key={card.label} className="rounded-2xl border border-border/60 bg-card/60 p-4">
            <p className="text-xs text-muted-foreground">{card.label}</p>
            <p className="mt-1 text-xl font-semibold">{card.value}</p>
          </div>
        ))}
      </div>

      <section className="rounded-2xl border border-border/60 bg-card/60 p-4">
        <h3 className="text-sm font-semibold">Seu link de indicação</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Compartilhe este link: quem se cadastrar por ele e assinar um plano elegível gera sua
          comissão. O vínculo é registrado por cookie seguro — mesmo que o cadastro aconteça dias
          depois do clique.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-muted px-3 py-2 text-xs">
            {link}
          </code>
          <CopyLinkButton link={link} />
        </div>
        {data.reversedCents + data.canceledCents > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">
            Comissões revertidas: {formatPrice(data.reversedCents)} · canceladas:{' '}
            {formatPrice(data.canceledCents)}
          </p>
        )}
      </section>

      <p className="text-xs text-muted-foreground">
        Por privacidade, você nunca vê CPF, telefone ou endereço dos indicados — apenas o primeiro
        nome. O pagamento dos saques é feito pelo administrador fora do sistema.
      </p>
    </div>
  );
}
