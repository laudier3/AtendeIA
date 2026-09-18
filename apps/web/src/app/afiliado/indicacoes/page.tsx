import Link from 'next/link';

import { AdminBadge, AdminEmpty, AdminList, AdminPagination } from '@/components/admin/admin-ui';
import { formatDateTime } from '@/lib/admin/admin-format';
import { listAffiliateReferrals } from '@/lib/affiliate/affiliate-core';
import { maskReferredName } from '@/lib/affiliate/mask';
import { requireAffiliatePage } from '@/lib/affiliate/page-guard';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Indicações' };

type SearchParams = Promise<{ status?: string | string[]; page?: string | string[] }>;

const PAGE_SIZE = 20;
const STATUSES = ['SIGNED_UP', 'CONVERTED', 'EXPIRED'] as const;

const STATUS_LABELS: Record<(typeof STATUSES)[number], string> = {
  SIGNED_UP: 'Cadastrada',
  CONVERTED: 'Convertida',
  EXPIRED: 'Expirada',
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
 * Indicações do afiliado (spec §23): nomes SEMPRE mascarados ("João ****")
 * — CPF/telefone/endereço nunca chegam aqui. Dados escopados pela sessão.
 */
export default async function AffiliateReferralsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { affiliate } = await requireAffiliatePage();
  const params = await searchParams;
  const page = parsePage(params.page);
  const status = parseStatus(params.status);

  const data = await listAffiliateReferrals(affiliate.id, { page, pageSize: PAGE_SIZE, status });

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Indicações</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {data.total} indica{data.total === 1 ? 'ção' : 'ções'} — nomes exibidos parcialmente por
          privacidade.
        </p>
      </section>

      <nav aria-label="Filtrar por status" className="flex flex-wrap gap-1">
        <Link
          href="/afiliado/indicacoes"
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
            href={`/afiliado/indicacoes?status=${value}`}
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
        <AdminEmpty title="Nenhuma indicação encontrada" />
      ) : (
        <AdminList>
          {data.rows.map((row) => {
            const referral = row as {
              id: string;
              status: string;
              signedUpAt: Date | null;
              convertedAt: Date | null;
              createdAt: Date;
              referredUser: { name: string } | null;
              commissions: Array<{ status: string; amountCents: number }>;
            };
            return (
              <div
                key={referral.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {referral.referredUser
                      ? maskReferredName(referral.referredUser.name)
                      : 'Visitante'}
                    <AdminBadge variant={referral.status === 'CONVERTED' ? 'default' : 'outline'}>
                      {STATUS_LABELS[referral.status as (typeof STATUSES)[number]] ??
                        referral.status}
                    </AdminBadge>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    clique em {formatDateTime(referral.createdAt)}
                    {referral.signedUpAt && ` · cadastro em ${formatDateTime(referral.signedUpAt)}`}
                    {referral.convertedAt &&
                      ` · conversão em ${formatDateTime(referral.convertedAt)}`}
                    {referral.commissions.map((commission) => (
                      <span key={`${commission.status}-${commission.amountCents}`}>
                        {' '}
                        · comissão {formatPrice(commission.amountCents)} ({commission.status})
                      </span>
                    ))}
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
        basePath="/afiliado/indicacoes"
        searchParams={params}
      />
    </div>
  );
}
