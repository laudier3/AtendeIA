import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { listAdminWhatsAppConnections } from '@/lib/admin/admin-core';
import { formatDateTime } from '@/lib/admin/admin-format';

export const metadata = { title: 'WhatsApp' };

type SearchParams = Promise<{ q?: string | string[]; page?: string | string[] }>;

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

/** Conexões WhatsApp de todos os tenants — display apenas (spec §31). */
export default async function AdminWhatsAppPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);

  const { total, rows } = await listAdminWhatsAppConnections({ page, pageSize: PAGE_SIZE, q });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="WhatsApp"
        description={`${total} conex${total === 1 ? 'ão' : 'ões'} com a WhatsApp Cloud API.`}
      />

      <AdminSearchForm
        action="/admin/whatsapp"
        defaultValue={q}
        placeholder="Buscar por empresa ou número"
      />

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhuma conexão encontrada" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const connection = row as {
              id: string;
              phoneNumberId: string;
              displayName: string | null;
              phone: string | null;
              status: string;
              tokenExpiresAt: Date | null;
              webhookVerifiedAt: Date | null;
              createdAt: Date;
              tenant: { id: string; name: string; slug: string };
            };
            return (
              <div
                key={connection.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {connection.displayName ?? 'Número sem nome'}
                    {connection.status === 'ACTIVE' ? (
                      <AdminBadge variant="default">Ativa</AdminBadge>
                    ) : (
                      <AdminBadge variant="secondary">Verificação pendente</AdminBadge>
                    )}
                    <AdminBadge variant="outline">{connection.tenant.name}</AdminBadge>
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {connection.phone ?? connection.phoneNumberId}
                    {connection.webhookVerifiedAt && (
                      <> · webhook verificado em {formatDateTime(connection.webhookVerifiedAt)}</>
                    )}
                    {connection.tokenExpiresAt && (
                      <> · token expira em {formatDateTime(connection.tokenExpiresAt)}</>
                    )}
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
        basePath="/admin/whatsapp"
        searchParams={params}
      />
    </div>
  );
}
