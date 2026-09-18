import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { listAdminAuditLogs } from '@/lib/admin/admin-core';
import { formatDateTime } from '@/lib/admin/admin-format';

export const metadata = { title: 'Logs' };

type SearchParams = Promise<{ q?: string | string[]; page?: string | string[] }>;

const PAGE_SIZE = 30;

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

/** Trilha de auditoria global — nunca contém senhas/tokens/segredos (spec §30). */
export default async function AdminLogsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);

  const { total, rows } = await listAdminAuditLogs({ page, pageSize: PAGE_SIZE, action: q });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Logs"
        description={`${total} registro${total === 1 ? '' : 's'} de auditoria, mais recentes primeiro.`}
      />

      <AdminSearchForm
        action="/admin/logs"
        defaultValue={q}
        placeholder="Filtrar por ação (ex.: commission)"
      />

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhum registro encontrado" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const log = row as {
              id: string;
              action: string;
              ip: string | null;
              metadata: unknown;
              createdAt: Date;
              user: { id: string; name: string; email: string } | null;
              tenant: { id: string; name: string } | null;
            };
            const metadataText =
              log.metadata && Object.keys(log.metadata as object).length > 0
                ? JSON.stringify(log.metadata)
                : null;
            return (
              <div key={log.id} className="rounded-xl px-3 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium">
                    {log.action}
                  </code>
                  {log.tenant && <AdminBadge variant="outline">{log.tenant.name}</AdminBadge>}
                  <span className="text-xs text-muted-foreground">
                    {formatDateTime(log.createdAt)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {log.user ? `${log.user.name} <${log.user.email}>` : 'sistema'}
                  {log.ip && ` · ip ${log.ip}`}
                </p>
                {metadataText && (
                  <p className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/40 px-2 py-1 font-mono text-[11px] text-muted-foreground">
                    {metadataText}
                  </p>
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
        basePath="/admin/logs"
        searchParams={params}
      />
    </div>
  );
}
