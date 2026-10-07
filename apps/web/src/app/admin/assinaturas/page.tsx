import Link from 'next/link';

import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { CancelSubscriptionButton } from '@/components/admin/admin-actions';
import { listAdminSubscriptions } from '@/lib/admin/admin-core';
import { formatDate } from '@/lib/admin/admin-format';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Assinaturas' };

type SearchParams = Promise<{
  q?: string | string[];
  status?: string | string[];
  page?: string | string[];
}>;

const PAGE_SIZE = 20;
const STATUS_TABS = [
  { value: '', label: 'Todas' },
  { value: 'ACTIVE', label: 'Ativas' },
  { value: 'PAST_DUE', label: 'Em atraso' },
  { value: 'CANCELED', label: 'Canceladas' },
] as const;

function parsePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function parseQ(raw: string | string[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim().slice(0, 200);
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function parseStatus(
  raw: string | string[] | undefined,
): 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'ACTIVE' || value === 'PAST_DUE' || value === 'CANCELED') return value;
  return undefined;
}

/** Assinaturas Stripe sincronizadas por webhook (spec §8). */
export default async function AdminSubscriptionsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);
  const status = parseStatus(params.status);

  const { total, rows } = await listAdminSubscriptions({ page, pageSize: PAGE_SIZE, q, status });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Assinaturas"
        description={`${total} assinatura${total === 1 ? '' : 's'} sincronizada${total === 1 ? '' : 's'} com a Stripe.`}
      />

      <AdminSearchForm
        action="/admin/assinaturas"
        defaultValue={q}
        placeholder="Buscar por empresa"
      />

      <nav aria-label="Filtrar por status" className="flex flex-wrap gap-1">
        {STATUS_TABS.map((tab) => (
          <Link
            key={tab.value || 'all'}
            href={tab.value ? `/admin/assinaturas?status=${tab.value}` : '/admin/assinaturas'}
            aria-current={(status ?? '') === tab.value ? 'page' : undefined}
            className={
              (status ?? '') === tab.value
                ? 'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground'
                : 'rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground'
            }
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhuma assinatura encontrada" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const sub = row as {
              id: string;
              status: string;
              cancelAtPeriodEnd: boolean;
              currentPeriodEnd: Date | null;
              canceledAt: Date | null;
              createdAt: Date;
              tenant: { id: string; name: string; slug: string };
              plan: { code: string; name: string; priceCents: number };
            };
            return (
              <div key={sub.id} className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <Link
                      href={`/admin/tenants/${sub.tenant.id}`}
                      className="outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {sub.tenant.name}
                    </Link>
                    <AdminBadge variant="outline">{sub.plan.code}</AdminBadge>
                    {sub.status === 'ACTIVE' && <AdminBadge variant="default">Ativa</AdminBadge>}
                    {sub.status === 'TRIALING' && (
                      <AdminBadge variant="outline">Teste grátis</AdminBadge>
                    )}
                    {sub.status === 'PAST_DUE' && (
                      <AdminBadge variant="destructive">Em atraso</AdminBadge>
                    )}
                    {sub.status === 'CANCELED' && (
                      <AdminBadge variant="outline">Cancelada</AdminBadge>
                    )}
                    {sub.cancelAtPeriodEnd && sub.status !== 'CANCELED' && (
                      <AdminBadge variant="secondary">Cancela no fim do período</AdminBadge>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {formatPrice(sub.plan.priceCents)}/mês
                    {sub.currentPeriodEnd && ` · período até ${formatDate(sub.currentPeriodEnd)}`}
                    {sub.canceledAt && ` · cancelada em ${formatDate(sub.canceledAt)}`}
                  </span>
                </span>
                {sub.status !== 'CANCELED' && <CancelSubscriptionButton subscriptionId={sub.id} />}
              </div>
            );
          })}
        </AdminList>
      )}

      <AdminPagination
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        basePath="/admin/assinaturas"
        searchParams={params}
      />
    </div>
  );
}
