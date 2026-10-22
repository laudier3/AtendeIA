import Link from 'next/link';

import {
  AdminBadge,
  AdminEmpty,
  AdminList,
  AdminPageHeader,
  AdminPagination,
  AdminSearchForm,
} from '@/components/admin/admin-ui';
import { formatDate } from '@/lib/admin/admin-format';
import { listAdminFeedback } from '@/lib/feedback/feedback-core';
import {
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_CATEGORY_ORDER,
  FEEDBACK_CATEGORY_VARIANTS,
  FEEDBACK_PRIORITY_LABELS,
  FEEDBACK_PRIORITY_VARIANTS,
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_STATUS_ORDER,
  FEEDBACK_STATUS_VARIANTS,
  type FeedbackCategory,
  type FeedbackStatus,
} from '@/lib/feedback/labels';

export const metadata = { title: 'Feedback' };

type SearchParams = Promise<{
  q?: string | string[];
  status?: string | string[];
  category?: string | string[];
  period?: string | string[];
  page?: string | string[];
}>;

const PAGE_SIZE = 15;

/** ?status= / ?category= / ?period= via allowlist (nunca string livre no Prisma). */
function parseAllowlist<T extends string>(
  raw: string | string[] | undefined,
  allowed: readonly T[],
): T | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return allowed.includes(value as T) ? (value as T) : undefined;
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

/** Aba de filtro GET — ativa quando o parâmetro casa com o valor. */
function FilterTab({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={
        active
          ? 'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground'
          : 'rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50'
      }
    >
      {label}
    </Link>
  );
}

/** Feedback dos usuários do painel: busca, filtros por status/categoria/
 * período, paginação — visualização detalhada no link de cada linha. */
export default async function AdminFeedbackPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const q = parseQ(params.q);
  const status = parseAllowlist(params.status, FEEDBACK_STATUS_ORDER);
  const category = parseAllowlist(params.category, FEEDBACK_CATEGORY_ORDER);
  const period = parseAllowlist(params.period, ['7d', '30d', '90d'] as const);

  const { total, rows } = await listAdminFeedback({
    page,
    pageSize: PAGE_SIZE,
    q,
    status: status as FeedbackStatus | undefined,
    category: category as FeedbackCategory | undefined,
    period,
  });

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Feedback"
        description={`${total} feedback${total === 1 ? '' : 's'} enviado${total === 1 ? '' : 's'} pelos usuários do painel.`}
      />

      <AdminSearchForm
        action="/admin/feedback"
        defaultValue={q}
        placeholder="Buscar por título, descrição ou autor"
      />

      <nav aria-label="Filtrar por status" className="flex flex-wrap gap-1">
        <FilterTab href="/admin/feedback" label="Todos" active={status === undefined} />
        {FEEDBACK_STATUS_ORDER.map((value) => (
          <FilterTab
            key={value}
            href={`/admin/feedback?status=${value}`}
            label={FEEDBACK_STATUS_LABELS[value]}
            active={status === value}
          />
        ))}
      </nav>

      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <nav aria-label="Filtrar por categoria" className="flex flex-wrap gap-1">
          {FEEDBACK_CATEGORY_ORDER.map((value) => (
            <FilterTab
              key={value}
              href={`/admin/feedback?category=${value}`}
              label={FEEDBACK_CATEGORY_LABELS[value]}
              active={category === value}
            />
          ))}
        </nav>
        <nav aria-label="Filtrar por período" className="flex flex-wrap gap-1">
          <FilterTab href="/admin/feedback?period=7d" label="7 dias" active={period === '7d'} />
          <FilterTab href="/admin/feedback?period=30d" label="30 dias" active={period === '30d'} />
          <FilterTab href="/admin/feedback?period=90d" label="90 dias" active={period === '90d'} />
        </nav>
      </div>

      {rows.length === 0 ? (
        <AdminEmpty
          title="Nenhum feedback encontrado"
          hint="Ajuste a busca ou os filtros — os envios dos usuários aparecem aqui."
        />
      ) : (
        <AdminList>
          {rows.map((row) => (
            <div key={row.id} className="space-y-1.5 rounded-xl px-3 py-3">
              <span className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/admin/feedback/${row.id}`}
                  className="text-sm font-medium outline-none transition-colors hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {row.title}
                </Link>
                <AdminBadge variant={FEEDBACK_CATEGORY_VARIANTS[row.category]}>
                  {FEEDBACK_CATEGORY_LABELS[row.category]}
                </AdminBadge>
                <AdminBadge variant={FEEDBACK_STATUS_VARIANTS[row.status]}>
                  {FEEDBACK_STATUS_LABELS[row.status]}
                </AdminBadge>
                <AdminBadge variant={FEEDBACK_PRIORITY_VARIANTS[row.priority]}>
                  {FEEDBACK_PRIORITY_LABELS[row.priority]}
                </AdminBadge>
                {row.satisfaction !== null && (
                  <AdminBadge variant="outline">★ {row.satisfaction}/5</AdminBadge>
                )}
              </span>
              <p className="text-xs text-muted-foreground">
                {row.user ? `${row.user.name} · ${row.user.email}` : 'autor removido'}
                {row.tenant ? ` · ${row.tenant.name}` : ''} · enviado em {formatDate(row.createdAt)}
                {row.sourcePage ? (
                  <>
                    {' '}
                    · origem <span className="font-mono">{row.sourcePage}</span>
                  </>
                ) : null}
              </p>
            </div>
          ))}
        </AdminList>
      )}

      <AdminPagination
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        basePath="/admin/feedback"
        searchParams={params}
      />
    </div>
  );
}
