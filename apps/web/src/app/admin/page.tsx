import Link from 'next/link';

import { AdminBadge, AdminPageHeader } from '@/components/admin/admin-ui';
import { getAdminDashboardStats } from '@/lib/admin/admin-core';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Visão geral' };

/** Dashboard administrativo (spec §5): totais agregados em paralelo. */
export default async function AdminDashboardPage() {
  const stats = await getAdminDashboardStats();

  const cards = [
    {
      label: 'Usuários',
      value: String(stats.users.total),
      detail: `${stats.users.newLast30d} novos (30d) · ${stats.users.blocked} bloqueados`,
      href: '/admin/usuarios',
    },
    {
      label: 'Tenants',
      value: String(stats.tenants.total),
      detail: 'empresas ativas na plataforma',
      href: '/admin/tenants',
    },
    {
      label: 'MRR',
      value: formatPrice(stats.subscriptions.mrrCents),
      detail: `${stats.subscriptions.active} assinaturas ativas`,
      href: '/admin/assinaturas',
    },
    {
      label: 'Afiliados',
      value: String(stats.affiliates.total),
      detail: `${stats.affiliates.active} ativos`,
      href: '/admin/afiliados',
    },
    {
      label: 'Pagamentos',
      value: formatPrice(stats.payments.amountCents),
      detail: `${stats.payments.total} vendas registradas`,
      href: '/admin/pagamentos',
    },
  ] as const;

  const subscriptionBreakdown = [
    { label: 'Ativas', value: stats.subscriptions.active, variant: 'default' as const },
    { label: 'Em atraso', value: stats.subscriptions.pastDue, variant: 'secondary' as const },
    { label: 'Canceladas', value: stats.subscriptions.canceled, variant: 'outline' as const },
    { label: 'Total', value: stats.subscriptions.total, variant: 'outline' as const },
  ];

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Visão geral"
        description="Saúde da plataforma: usuários, receita, afiliados e pagamentos."
      />

      <section
        aria-label="Indicadores"
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
      >
        {cards.map((card) => (
          <Link
            key={card.label}
            href={card.href}
            className="rounded-2xl border border-border/60 bg-card/60 p-4 outline-none transition-colors hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="block text-xs font-medium text-muted-foreground">{card.label}</span>
            <span className="mt-1 block text-xl font-bold tracking-tight sm:text-2xl">
              {card.value}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">{card.detail}</span>
          </Link>
        ))}
      </section>

      <section aria-label="Assinaturas por status">
        <h3 className="text-sm font-semibold text-foreground">Assinaturas</h3>
        <div className="mt-2 flex flex-wrap gap-2">
          {subscriptionBreakdown.map((item) => (
            <span
              key={item.label}
              className="flex items-center gap-2 rounded-xl border border-border/60 bg-card/60 px-3 py-2 text-xs"
            >
              <span className="text-muted-foreground">{item.label}</span>
              <AdminBadge variant={item.variant}>{item.value}</AdminBadge>
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}
