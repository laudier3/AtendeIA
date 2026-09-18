import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { listAdminPayments } from '@/lib/admin/admin-core';
import { formatDateTime } from '@/lib/admin/admin-format';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Pagamentos' };

type SearchParams = Promise<{
  q?: string | string[];
  status?: string | string[];
  page?: string | string[];
}>;

const PAGE_SIZE = 20;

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

function parseStatus(raw: string | string[] | undefined): 'PAID' | 'REFUNDED' | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'PAID' || value === 'REFUNDED') return value;
  return undefined;
}

/** Pagamentos/vendas registrados pelos tenants (spec §5). */
export default async function AdminPaymentsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);
  const status = parseStatus(params.status);

  const { total, rows } = await listAdminPayments({ page, pageSize: PAGE_SIZE, q, status });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Pagamentos"
        description={`${total} venda${total === 1 ? '' : 's'} registrada${total === 1 ? '' : 's'} nos painéis.`}
      />

      <AdminSearchForm
        action="/admin/pagamentos"
        defaultValue={q}
        placeholder="Buscar por empresa"
      />

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhum pagamento encontrado" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const payment = row as {
              id: string;
              amountCents: number;
              status: 'PAID' | 'REFUNDED';
              method: string | null;
              paidAt: Date | null;
              createdAt: Date;
              tenant: { id: string; name: string };
              contact: { name: string } | null;
            };
            return (
              <div
                key={payment.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {formatPrice(payment.amountCents)}
                    {payment.status === 'PAID' ? (
                      <AdminBadge variant="default">Pago</AdminBadge>
                    ) : (
                      <AdminBadge variant="destructive">Estornado</AdminBadge>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {payment.tenant.name} · {payment.contact?.name ?? 'sem contato'} ·{' '}
                    {payment.method ?? 'método não informado'}
                    {payment.paidAt && ` · pago em ${formatDateTime(payment.paidAt)}`}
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
        basePath="/admin/pagamentos"
        searchParams={params}
      />
    </div>
  );
}
