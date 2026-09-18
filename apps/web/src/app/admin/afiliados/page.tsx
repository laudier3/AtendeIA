import {
  AffiliateStatusButton,
  CreateAffiliateForm,
  RevealPixButton,
} from '@/components/admin/admin-actions';
import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { listAdminAffiliates } from '@/lib/admin/admin-core';
import { formatDate } from '@/lib/admin/admin-format';

export const metadata = { title: 'Afiliados' };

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

function parseStatus(raw: string | string[] | undefined): 'ACTIVE' | 'DISABLED' | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'ACTIVE' || value === 'DISABLED') return value;
  return undefined;
}

/** Afiliados: link, chave PIX mascarada, status e contagens (spec §29). */
export default async function AdminAffiliatesPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);
  const status = parseStatus(params.status);

  const { total, rows } = await listAdminAffiliates({ page, pageSize: PAGE_SIZE, q, status });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Afiliados"
        description={`${total} afiliado${total === 1 ? '' : 's'} no programa de indicações.`}
      />

      <CreateAffiliateForm />
      <AdminSearchForm
        action="/admin/afiliados"
        defaultValue={q}
        placeholder="Buscar por nome, e-mail ou código"
      />

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhum afiliado encontrado" />
      ) : (
        <AdminList>
          {rows.map((row) => {
            const affiliate = row as {
              id: string;
              code: string;
              status: 'ACTIVE' | 'DISABLED';
              pixKeyType: string | null;
              pixKeyMasked: string | null;
              createdAt: Date;
              user: { id: string; name: string; email: string; blockedAt: Date | null };
              _count: { clicks: number; referrals: number; commissions: number };
            };
            return (
              <div
                key={affiliate.id}
                className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {affiliate.user.name}
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{affiliate.code}</code>
                    {affiliate.status === 'ACTIVE' ? (
                      <AdminBadge variant="default">Ativo</AdminBadge>
                    ) : (
                      <AdminBadge variant="destructive">Desativado</AdminBadge>
                    )}
                    {affiliate.user.blockedAt && (
                      <AdminBadge variant="destructive">Usuário bloqueado</AdminBadge>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {affiliate.user.email} · PIX: {affiliate.pixKeyMasked ?? 'não cadastrada'} ·{' '}
                    {affiliate._count.clicks} cliques · {affiliate._count.referrals} indicações ·{' '}
                    {affiliate._count.commissions} comissões · desde{' '}
                    {formatDate(affiliate.createdAt)}
                  </span>
                </span>
                <span className="flex shrink-0 flex-wrap items-center gap-2">
                  <RevealPixButton affiliateId={affiliate.id} />
                  <AffiliateStatusButton affiliateId={affiliate.id} status={affiliate.status} />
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
        basePath="/admin/afiliados"
        searchParams={params}
      />
    </div>
  );
}
