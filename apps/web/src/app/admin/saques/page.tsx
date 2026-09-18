import Link from 'next/link';

import { PayoutCancelButton, PayoutPayForm } from '@/components/admin/admin-actions';
import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
} from '@/components/admin/admin-ui';
import { listAdminPayouts } from '@/lib/admin/admin-core';
import { formatDateTime } from '@/lib/admin/admin-format';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Saques' };

type SearchParams = Promise<{ status?: string | string[]; page?: string | string[] }>;

const PAGE_SIZE = 20;

function parsePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function parseStatus(
  raw: string | string[] | undefined,
): 'REQUESTED' | 'PAID' | 'CANCELED' | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'REQUESTED' || value === 'PAID' || value === 'CANCELED') return value;
  return undefined;
}

/** Saques: pagamento é EXTERNO (PIX manual) — o admin registra aqui (spec §28). */
export default async function AdminPayoutsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const status = parseStatus(params.status);

  const { total, rows } = await listAdminPayouts({ page, pageSize: PAGE_SIZE, status });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Saques"
        description={`${total} saque${total === 1 ? '' : 's'} — pague o PIX fora do sistema e registre o comprovante aqui.`}
      />

      <nav aria-label="Filtrar por status" className="flex flex-wrap gap-1">
        {[
          { value: '', label: 'Todos' },
          { value: 'REQUESTED', label: 'Em análise' },
          { value: 'PAID', label: 'Pagos' },
          { value: 'CANCELED', label: 'Cancelados' },
        ].map((tab) => (
          <Link
            key={tab.value || 'all'}
            href={tab.value ? `/admin/saques?status=${tab.value}` : '/admin/saques'}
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
        <AdminEmpty title="Nenhum saque encontrado" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const payout = row as {
              id: string;
              amountCents: number;
              status: 'REQUESTED' | 'PAID' | 'CANCELED';
              pixKeyType: string;
              pixKeyMasked: string;
              requestedAt: Date;
              processedAt: Date | null;
              externalReference: string | null;
              notes: string | null;
              processedBy: { id: string; name: string } | null;
              affiliate: {
                id: string;
                code: string;
                user: { id: string; name: string; email: string };
              };
              _count: { commissions: number };
            };
            return (
              <div key={payout.id} className="flex flex-col gap-2 rounded-xl px-3 py-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {formatPrice(payout.amountCents)}
                      {payout.status === 'REQUESTED' && (
                        <AdminBadge variant="secondary">Em análise</AdminBadge>
                      )}
                      {payout.status === 'PAID' && <AdminBadge variant="default">Pago</AdminBadge>}
                      {payout.status === 'CANCELED' && (
                        <AdminBadge variant="outline">Cancelado</AdminBadge>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {payout.affiliate.user.name} ({payout.affiliate.code}) · PIX{' '}
                      {payout.pixKeyType}: {payout.pixKeyMasked} · {payout._count.commissions}{' '}
                      comiss
                      {payout._count.commissions === 1 ? 'ão' : 'ões'} · solicitado em{' '}
                      {formatDateTime(payout.requestedAt)}
                      {payout.processedAt && payout.status !== 'CANCELED' && (
                        <>
                          {' '}
                          · pago em {formatDateTime(payout.processedAt)} por{' '}
                          {payout.processedBy?.name ?? '—'}
                        </>
                      )}
                      {payout.externalReference && <> · ref: {payout.externalReference}</>}
                      {payout.notes && <> · {payout.notes}</>}
                    </span>
                  </span>
                </div>
                {payout.status === 'REQUESTED' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <PayoutPayForm payoutId={payout.id} />
                    <PayoutCancelButton payoutId={payout.id} />
                  </div>
                )}
              </div>
            );
          })}
        </AdminList>
      )}

      <AdminPagination
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        basePath="/admin/saques"
        searchParams={params}
      />
    </div>
  );
}
