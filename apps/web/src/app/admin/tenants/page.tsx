import Link from 'next/link';

import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { listAdminTenants } from '@/lib/admin/admin-core';
import { formatDate } from '@/lib/admin/admin-format';

export const metadata = { title: 'Tenants' };

type SearchParams = Promise<{ q?: string | string[]; page?: string | string[] }>;

const PAGE_SIZE = 20;
const SUBSCRIPTION_BADGE: Record<string, 'default' | 'outline' | 'destructive'> = {
  ACTIVE: 'default',
  PAST_DUE: 'destructive',
  CANCELED: 'outline',
};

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

/** Tenants com plano, assinatura e contagens (spec §7). */
export default async function AdminTenantsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);

  const { total, rows } = await listAdminTenants({ page, pageSize: PAGE_SIZE, q });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Tenants"
        description={`${total} empresa${total === 1 ? '' : 's'} na plataforma.`}
      />
      <AdminSearchForm
        action="/admin/tenants"
        defaultValue={q}
        placeholder="Buscar por nome ou slug"
      />

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhum tenant encontrado" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const tenant = row as {
              id: string;
              name: string;
              slug: string;
              createdAt: Date;
              plan: { code: string; name: string; priceCents: number };
              subscription: { status: string; cancelAtPeriodEnd: boolean } | null;
              _count: { users: number; conversations: number };
            };
            return (
              <div
                key={tenant.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <Link
                    href={`/admin/tenants/${tenant.id}`}
                    className="flex flex-wrap items-center gap-2 text-sm font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {tenant.name}
                    <AdminBadge variant="outline">{tenant.plan.code}</AdminBadge>
                    {tenant.subscription && (
                      <AdminBadge
                        variant={SUBSCRIPTION_BADGE[tenant.subscription.status] ?? 'outline'}
                      >
                        {tenant.subscription.status === 'ACTIVE'
                          ? 'Ativa'
                          : tenant.subscription.status === 'PAST_DUE'
                            ? 'Em atraso'
                            : 'Cancelada'}
                      </AdminBadge>
                    )}
                  </Link>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {tenant.slug} · {tenant._count.users} usuário
                    {tenant._count.users === 1 ? '' : 's'} · {tenant._count.conversations} conversas
                    · desde {formatDate(tenant.createdAt)}
                  </span>
                </span>
              </div>
            );
          })}
        </AdminList>
      )}

      <AdminPagination
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        basePath="/admin/tenants"
        searchParams={params}
      />
    </div>
  );
}
