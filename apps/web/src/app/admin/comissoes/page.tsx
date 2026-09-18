import Link from 'next/link';

import { CommissionTransitionButtons } from '@/components/admin/admin-actions';
import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
} from '@/components/admin/admin-ui';
import { listAdminCommissions } from '@/lib/admin/admin-core';
import { formatDate } from '@/lib/admin/admin-format';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Comissões' };

type SearchParams = Promise<{ status?: string | string[]; page?: string | string[] }>;

const PAGE_SIZE = 20;
const STATUSES = ['PENDING', 'AVAILABLE', 'PAID', 'CANCELED', 'REVERSED'] as const;

const STATUS_LABELS: Record<(typeof STATUSES)[number], string> = {
  PENDING: 'Pendente',
  AVAILABLE: 'Disponível',
  PAID: 'Paga',
  CANCELED: 'Cancelada',
  REVERSED: 'Revertida',
};

const STATUS_BADGES: Record<
  (typeof STATUSES)[number],
  'default' | 'outline' | 'secondary' | 'destructive'
> = {
  PENDING: 'secondary',
  AVAILABLE: 'default',
  PAID: 'outline',
  CANCELED: 'outline',
  REVERSED: 'destructive',
};

function parsePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function parseStatus(raw: string | string[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && (STATUSES as readonly string[]).includes(value) ? value : undefined;
}

/** Comissões com transições administrativas auditadas (spec §27/§29). */
export default async function AdminCommissionsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const status = parseStatus(params.status);

  const { total, rows } = await listAdminCommissions({ page, pageSize: PAGE_SIZE, status });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Comissões"
        description={`${total} comiss${total === 1 ? 'ão' : 'ões'} — aprovar, cancelar e reverter são ações auditadas.`}
      />

      <nav aria-label="Filtrar por status" className="flex flex-wrap gap-1">
        <Link
          href="/admin/comissoes"
          aria-current={status === undefined ? 'page' : undefined}
          className={
            status === undefined
              ? 'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground'
              : 'rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground'
          }
        >
          Todas
        </Link>
        {STATUSES.map((value) => (
          <Link
            key={value}
            href={`/admin/comissoes?status=${value}`}
            aria-current={status === value ? 'page' : undefined}
            className={
              status === value
                ? 'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground'
                : 'rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground'
            }
          >
            {STATUS_LABELS[value]}
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhuma comissão encontrada" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const commission = row as {
              id: string;
              amountCents: number;
              status: string;
              approvedAt: Date | null;
              paidAt: Date | null;
              reversedAt: Date | null;
              canceledAt: Date | null;
              createdAt: Date;
              payoutId: string | null;
              affiliate: { id: string; code: string; user: { name: string; email: string } };
              referral: {
                id: string;
                referredUser: { name: string; email: string } | null;
                tenant: { id: string; name: string } | null;
              };
            };
            return (
              <div
                key={commission.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {formatPrice(commission.amountCents)}
                    <AdminBadge
                      variant={
                        STATUS_BADGES[commission.status as (typeof STATUSES)[number]] ?? 'outline'
                      }
                    >
                      {STATUS_LABELS[commission.status as (typeof STATUSES)[number]] ??
                        commission.status}
                    </AdminBadge>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    Afiliado: {commission.affiliate.user.name} ({commission.affiliate.code}) ·
                    indicado: {commission.referral.referredUser?.name ?? '—'}
                    {commission.referral.tenant && ` · ${commission.referral.tenant.name}`} · criada
                    em {formatDate(commission.createdAt)}
                    {commission.approvedAt &&
                      ` · disponível em ${formatDate(commission.approvedAt)}`}
                    {commission.paidAt && ` · paga em ${formatDate(commission.paidAt)}`}
                    {commission.reversedAt &&
                      ` · revertida em ${formatDate(commission.reversedAt)}`}
                    {commission.canceledAt &&
                      ` · cancelada em ${formatDate(commission.canceledAt)}`}
                  </span>
                </span>
                <span className="shrink-0">
                  <CommissionTransitionButtons
                    commissionId={commission.id}
                    status={commission.status}
                  />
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
        basePath="/admin/comissoes"
        searchParams={params}
      />
    </div>
  );
}
