import Link from 'next/link';

import { AdminBadge, AdminEmpty, AdminList, AdminPagination } from '@/components/admin/admin-ui';
import { formatDateTime } from '@/lib/admin/admin-format';
import { listAffiliateCommissions } from '@/lib/affiliate/affiliate-core';
import { maskReferredName } from '@/lib/affiliate/mask';
import { requireAffiliatePage } from '@/lib/affiliate/page-guard';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Ganhos' };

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

/** Ganhos do afiliado (comissões próprias, escopadas pela sessão). */
export default async function AffiliateCommissionsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { affiliate } = await requireAffiliatePage();
  const params = await searchParams;
  const page = parsePage(params.page);
  const status = parseStatus(params.status);

  const data = await listAffiliateCommissions(affiliate.id, { page, pageSize: PAGE_SIZE, status });

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Ganhos</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {data.total} comiss{data.total === 1 ? 'ão' : 'ões'} — valores gerados a partir de
          pagamentos confirmados.
        </p>
      </section>

      <nav aria-label="Filtrar por status" className="flex flex-wrap gap-1">
        <Link
          href="/afiliado/ganhos"
          aria-current={status === undefined ? 'page' : undefined}
          className={
            status === undefined
              ? 'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground'
              : 'rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground'
          }
        >
          Todos
        </Link>
        {STATUSES.map((value) => (
          <Link
            key={value}
            href={`/afiliado/ganhos?status=${value}`}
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

      {data.rows.length === 0 ? (
        <AdminEmpty title="Nenhuma comissão encontrada" />
      ) : (
        <AdminList>
          {data.rows.map((row) => {
            const commission = row as {
              id: string;
              status: string;
              amountCents: number;
              approvedAt: Date | null;
              paidAt: Date | null;
              reversedAt: Date | null;
              createdAt: Date;
              referral: { referredUser: { name: string } | null };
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
                    indicado:{' '}
                    {commission.referral?.referredUser
                      ? maskReferredName(commission.referral.referredUser.name)
                      : '—'}{' '}
                    · gerada em {formatDateTime(commission.createdAt)}
                    {commission.approvedAt &&
                      ` · disponível em ${formatDateTime(commission.approvedAt)}`}
                    {commission.paidAt && ` · paga em ${formatDateTime(commission.paidAt)}`}
                    {commission.reversedAt &&
                      ` · revertida em ${formatDateTime(commission.reversedAt)}`}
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
        total={data.total}
        basePath="/afiliado/ganhos"
        searchParams={params}
      />
    </div>
  );
}
