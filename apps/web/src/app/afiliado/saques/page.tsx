import Link from 'next/link';

import {
  AffiliatePayoutCancelButton,
  PayoutRequestForm,
} from '@/components/afiliado/affiliate-actions';
import { AdminBadge, AdminEmpty, AdminList, AdminPagination } from '@/components/admin/admin-ui';
import { formatDateTime } from '@/lib/admin/admin-format';
import { listAffiliatePayouts } from '@/lib/affiliate/affiliate-core';
import { requireAffiliatePage } from '@/lib/affiliate/page-guard';
import { getAffiliateBalance } from '@/lib/affiliate/payout-core';
import { getAffiliateSettings } from '@/lib/affiliate/settings';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Saques' };

type SearchParams = Promise<{ status?: string | string[]; page?: string | string[] }>;

const PAGE_SIZE = 20;
const STATUSES = ['REQUESTED', 'PAID', 'CANCELED'] as const;

const STATUS_LABELS: Record<(typeof STATUSES)[number], string> = {
  REQUESTED: 'Em análise',
  PAID: 'Pago',
  CANCELED: 'Cancelado',
};

function parsePage(raw: string | string[] | undefined): number {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

function parseStatus(raw: string | string[] | undefined): (typeof STATUSES)[number] | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && (STATUSES as readonly string[]).includes(value)
    ? (value as (typeof STATUSES)[number])
    : undefined;
}

/**
 * Saques (spec §27/§28): o valor sai SEMPRE do saldo calculado no backend;
 * o pagamento é feito pelo admin FORA do sistema e registrado aqui.
 * Um saque em análise por vez (guardas de concorrência no servidor).
 */
export default async function AffiliatePayoutsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { affiliate } = await requireAffiliatePage();
  const params = await searchParams;
  const page = parsePage(params.page);
  const status = parseStatus(params.status);

  const [balanceCents, settings, data] = await Promise.all([
    getAffiliateBalance(affiliate.id),
    getAffiliateSettings(),
    listAffiliatePayouts(affiliate.id, { page, pageSize: PAGE_SIZE, status }),
  ]);

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Saques</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Saldo disponível: {formatPrice(balanceCents)} · mínimo para saque:{' '}
          {formatPrice(settings.minimumPayoutCents)}. O valor do saque é sempre o saldo total
          disponível, calculado no servidor.
        </p>
      </section>

      <section className="rounded-2xl border border-border/60 bg-card/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {balanceCents < settings.minimumPayoutCents
              ? `Acumule ${formatPrice(settings.minimumPayoutCents - balanceCents)} para poder solicitar.`
              : 'Você já pode solicitar o saque do saldo total.'}
          </p>
          <PayoutRequestForm balanceCents={balanceCents} />
        </div>
      </section>

      <nav aria-label="Filtrar por status" className="flex flex-wrap gap-1">
        <Link
          href="/afiliado/saques"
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
            href={`/afiliado/saques?status=${value}`}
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
        <AdminEmpty title="Nenhum saque encontrado" />
      ) : (
        <AdminList>
          {data.rows.map((row) => {
            const payout = row as {
              id: string;
              amountCents: number;
              status: string;
              pixKeyType: string;
              pixKeyMasked: string;
              requestedAt: Date;
              processedAt: Date | null;
              externalReference: string | null;
              notes: string | null;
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
                      chave {payout.pixKeyType}: {payout.pixKeyMasked} · solicitado em{' '}
                      {formatDateTime(payout.requestedAt)}
                      {payout.processedAt && payout.status !== 'CANCELED' && (
                        <> · processado em {formatDateTime(payout.processedAt)}</>
                      )}
                      {payout.externalReference && <> · ref: {payout.externalReference}</>}
                      {payout.notes && <> · {payout.notes}</>}
                    </span>
                  </span>
                </div>
                {payout.status === 'REQUESTED' && (
                  <AffiliatePayoutCancelButton payoutId={payout.id} />
                )}
              </div>
            );
          })}
        </AdminList>
      )}

      <AdminPagination
        page={page}
        pageSize={PAGE_SIZE}
        total={data.total}
        basePath="/afiliado/saques"
        searchParams={params}
      />
    </div>
  );
}
