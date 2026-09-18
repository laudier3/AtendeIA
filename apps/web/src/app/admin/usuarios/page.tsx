import Link from 'next/link';

import { UserBlockButton } from '@/components/admin/admin-actions';
import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { listAdminUsers } from '@/lib/admin/admin-core';
import { formatDate } from '@/lib/admin/admin-format';

export const metadata = { title: 'Usuários' };

type SearchParams = Promise<{
  q?: string | string[];
  blocked?: string | string[];
  page?: string | string[];
}>;

const PAGE_SIZE = 20;

/** ?blocked= via allowlist (nunca string livre no Prisma). */
function parseBlocked(raw: string | string[] | undefined): 'only' | 'exclude' | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'only' || value === 'exclude') return value;
  return undefined;
}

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

/** Usuários da plataforma: busca, filtro de bloqueio, edição permitida. */
export default async function AdminUsersPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);
  const blocked = parseBlocked(params.blocked);

  const { total, rows } = await listAdminUsers({ page, pageSize: PAGE_SIZE, q, blocked });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Usuários"
        description={`${total} usuário${total === 1 ? '' : 's'} na plataforma.`}
      />

      <AdminSearchForm
        action="/admin/usuarios"
        defaultValue={q}
        placeholder="Buscar por nome ou e-mail"
      />

      <nav aria-label="Filtrar por bloqueio" className="flex flex-wrap gap-1">
        {[
          { href: '/admin/usuarios', label: 'Todos' },
          { href: '/admin/usuarios?blocked=only', label: 'Bloqueados' },
          { href: '/admin/usuarios?blocked=exclude', label: 'Ativos' },
        ].map((tab) => {
          const active =
            tab.href === '/admin/usuarios'
              ? blocked === undefined
              : tab.href.includes(`blocked=${blocked}`);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? 'page' : undefined}
              className={
                active
                  ? 'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground'
                  : 'rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground'
              }
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>

      {rows.length === 0 ? (
        <AdminEmpty title="Nenhum usuário encontrado" hint="Ajuste a busca ou os filtros." />
      ) : (
        <AdminList>
          {rows.map((row) => (
            <div key={row.id} className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-medium">{row.name}</span>
                  {row.globalRole === 'SUPER_ADMIN' && (
                    <AdminBadge variant="default">Super admin</AdminBadge>
                  )}
                  {row.isAffiliate && <AdminBadge variant="secondary">Afiliado</AdminBadge>}
                  {row.blockedAt && <AdminBadge variant="destructive">Bloqueado</AdminBadge>}
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {row.email} ·{' '}
                  {row.firstTenant
                    ? `${row.firstTenant.name} (${row.firstTenant.role})`
                    : 'sem empresa'}{' '}
                  · cadastrado em {formatDate(row.createdAt)}
                </span>
              </span>
              <span className="shrink-0">
                <UserBlockButton userId={row.id} blocked={row.blockedAt !== null} />
              </span>
            </div>
          ))}
        </AdminList>
      )}

      <AdminPagination
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        basePath="/admin/usuarios"
        searchParams={params}
      />
    </div>
  );
}
