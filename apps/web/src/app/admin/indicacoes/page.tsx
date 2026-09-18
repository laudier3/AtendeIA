import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { listAdminReferrals } from '@/lib/admin/admin-core';
import { formatDate, formatDateTime } from '@/lib/admin/admin-format';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Indicações' };

type SearchParams = Promise<{
  q?: string | string[];
  status?: string | string[];
  period?: string | string[];
  page?: string | string[];
}>;

const PAGE_SIZE = 20;
const STATUSES = ['ATTRIBUTED', 'SIGNED_UP', 'CONVERTED', 'EXPIRED'] as const;
const PERIODS = ['7d', '30d', '90d'] as const;

const STATUS_LABELS: Record<(typeof STATUSES)[number], string> = {
  ATTRIBUTED: 'Clicou',
  SIGNED_UP: 'Cadastrou',
  CONVERTED: 'Converteu',
  EXPIRED: 'Expirada',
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

function parseOne(
  raw: string | string[] | undefined,
  allowed: readonly string[],
): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && allowed.includes(value) ? value : undefined;
}

/** Indicações com filtros (status/período) e dados de conversão (spec §29). */
export default async function AdminReferralsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);
  const status = parseOne(params.status, STATUSES) as (typeof STATUSES)[number] | undefined;
  const period = parseOne(params.period, PERIODS) as (typeof PERIODS)[number] | undefined;

  const { total, rows } = await listAdminReferrals({
    page,
    pageSize: PAGE_SIZE,
    q,
    status,
    period,
  });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Indicações"
        description={`${total} indicação${total === 1 ? '' : 'ões'} registrada${total === 1 ? '' : 's'}.`}
      />

      <AdminSearchForm
        action="/admin/indicacoes"
        defaultValue={q}
        placeholder="Buscar por afiliado ou indicado"
      />

      <div className="flex flex-wrap items-center gap-2">
        <select
          name="status"
          defaultValue={status ?? ''}
          className="h-9 rounded-lg border border-border bg-background px-2 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          form="filtros-indicacoes"
          aria-label="Filtrar por status"
        >
          <option value="">Todos os status</option>
          {STATUSES.map((value) => (
            <option key={value} value={value}>
              {STATUS_LABELS[value]}
            </option>
          ))}
        </select>
        <select
          name="period"
          defaultValue={period ?? ''}
          className="h-9 rounded-lg border border-border bg-background px-2 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          form="filtros-indicacoes"
          aria-label="Filtrar por período"
        >
          <option value="">Todo o período</option>
          <option value="7d">Últimos 7 dias</option>
          <option value="30d">Últimos 30 dias</option>
          <option value="90d">Últimos 90 dias</option>
        </select>
        <form id="filtros-indicacoes" method="GET" action="/admin/indicacoes" className="contents">
          <button
            type="submit"
            className="h-9 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Filtrar
          </button>
        </form>
      </div>

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhuma indicação encontrada" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const referral = row as {
              id: string;
              status: string;
              attributedAt: Date;
              signedUpAt: Date | null;
              convertedAt: Date | null;
              createdAt: Date;
              affiliate: { id: string; code: string; user: { name: string; email: string } };
              referredUser: { id: string; name: string; email: string } | null;
              tenant: { id: string; name: string; plan: { code: string } } | null;
              commissions: Array<{ id: string; status: string; amountCents: number }>;
            };
            return (
              <div
                key={referral.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {referral.referredUser?.name ?? 'Visitante anônimo'}
                    <AdminBadge variant="outline">
                      {STATUS_LABELS[referral.status as (typeof STATUSES)[number]] ??
                        referral.status}
                    </AdminBadge>
                    {referral.tenant && (
                      <AdminBadge variant="secondary">{referral.tenant.name}</AdminBadge>
                    )}
                    {referral.tenant && (
                      <AdminBadge variant="outline">{referral.tenant.plan.code}</AdminBadge>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    Afiliado: {referral.affiliate.user.name} ({referral.affiliate.code}) · clique em{' '}
                    {formatDateTime(referral.attributedAt)}
                    {referral.signedUpAt && ` · cadastro em ${formatDate(referral.signedUpAt)}`}
                    {referral.convertedAt && ` · conversão em ${formatDate(referral.convertedAt)}`}
                    {referral.commissions[0] &&
                      ` · comissão ${formatPrice(referral.commissions[0].amountCents)} (${referral.commissions[0].status})`}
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
        basePath="/admin/indicacoes"
        searchParams={params}
      />
    </div>
  );
}
