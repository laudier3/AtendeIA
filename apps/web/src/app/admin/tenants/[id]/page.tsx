import { notFound } from 'next/navigation';
import { uuidSchema } from '@smartatende/validation';

import { AdminBadge, AdminEmpty, AdminList, AdminPageHeader } from '@/components/admin/admin-ui';
import { getAdminTenantDetail } from '@/lib/admin/admin-core';
import { formatDate, formatDateTime } from '@/lib/admin/admin-format';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Detalhe do tenant' };

type Params = Promise<{ id: string }>;

/** Detalhe do tenant: usuários, plano, assinatura e WhatsApp (spec §7). */
export default async function AdminTenantDetailPage({ params }: { params: Params }) {
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const tenant = await getAdminTenantDetail(id);
  if (!tenant) notFound();

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title={tenant.name}
        description={`${tenant.slug} · desde ${formatDate(tenant.createdAt)}`}
      />

      <section aria-label="Plano e assinatura" className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
          <h3 className="text-sm font-semibold">Plano</h3>
          <p className="mt-2 text-sm">
            {tenant.plan.name} ({tenant.plan.code}) · {formatPrice(tenant.plan.priceCents)}/mês
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Limites: {JSON.stringify(tenant.plan.limits)}
          </p>
        </div>
        <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
          <h3 className="text-sm font-semibold">Assinatura</h3>
          {tenant.subscription ? (
            <>
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                {tenant.subscription.status === 'ACTIVE' && (
                  <AdminBadge variant="default">Ativa</AdminBadge>
                )}
                {tenant.subscription.status === 'PAST_DUE' && (
                  <AdminBadge variant="destructive">Em atraso</AdminBadge>
                )}
                {tenant.subscription.status === 'CANCELED' && (
                  <AdminBadge variant="outline">Cancelada</AdminBadge>
                )}
                {tenant.subscription.cancelAtPeriodEnd && (
                  <AdminBadge variant="secondary">Cancela no fim do período</AdminBadge>
                )}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Período: {formatDate(tenant.subscription.currentPeriodStart)} →{' '}
                {formatDate(tenant.subscription.currentPeriodEnd)}
                {tenant.subscription.canceledAt &&
                  ` · cancelada em ${formatDate(tenant.subscription.canceledAt)}`}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">Sem assinatura registrada.</p>
          )}
        </div>
      </section>

      <section aria-label="Usuários do tenant">
        <h3 className="text-sm font-semibold">Usuários ({tenant.users.length})</h3>
        {tenant.users.length === 0 ? (
          <AdminEmpty title="Nenhum usuário neste tenant" />
        ) : (
          <AdminList>
            {tenant.users.map((membership) => (
              <div
                key={membership.user.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {membership.user.name}
                    <AdminBadge variant="outline">{membership.role}</AdminBadge>
                    {membership.user.blockedAt && (
                      <AdminBadge variant="destructive">Bloqueado</AdminBadge>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {membership.user.email} · membro desde {formatDate(membership.joinedAt)}
                  </span>
                </span>
              </div>
            ))}
          </AdminList>
        )}
      </section>

      <section aria-label="Conexões WhatsApp">
        <h3 className="text-sm font-semibold">
          WhatsApp ({tenant.whatsappConnections.length}) · {tenant._count.conversations} conversas ·{' '}
          {tenant._count.contacts} contatos · {tenant._count.payments} pagamentos
        </h3>
        {tenant.whatsappConnections.length === 0 ? (
          <AdminEmpty title="Nenhuma conexão WhatsApp" />
        ) : (
          <AdminList>
            {tenant.whatsappConnections.map((connection) => (
              <div
                key={connection.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {connection.displayName ?? connection.phoneNumberId}
                    {connection.status === 'ACTIVE' ? (
                      <AdminBadge variant="default">Ativa</AdminBadge>
                    ) : (
                      <AdminBadge variant="secondary">Verificação pendente</AdminBadge>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {connection.phone ?? connection.phoneNumberId}
                    {connection.webhookVerifiedAt &&
                      ` · webhook verificado em ${formatDateTime(connection.webhookVerifiedAt)}`}
                    {connection.tokenExpiresAt &&
                      ` · token expira em ${formatDate(connection.tokenExpiresAt)}`}
                  </span>
                </span>
              </div>
            ))}
          </AdminList>
        )}
      </section>
    </div>
  );
}
