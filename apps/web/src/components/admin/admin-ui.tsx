import Link from 'next/link';
import type { ReactNode } from 'react';
import { Inbox, Search } from 'lucide-react';

import { Badge } from '@smartatende/ui';
import { cn } from '@smartatende/ui';

/** Cabeçalho padrão de página admin (título + descrição + ações). */
export function AdminPageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <section aria-label="Título" className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions}
    </section>
  );
}

/** Lista em linhas (mesma linguagem visual das listas do painel). */
export function AdminList({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card/60 px-2 py-1 shadow-sm">
      {children}
    </div>
  );
}

/** Estado vazio padrão. */
export function AdminEmpty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
      <span
        aria-hidden="true"
        className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground"
      >
        <Inbox className="size-5" />
      </span>
      <p className="text-sm font-medium text-foreground">{title}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Busca simples via GET (mantém os demais parâmetros fora de página). */
export function AdminSearchForm({
  defaultValue,
  placeholder,
  action,
  children,
}: {
  defaultValue?: string | undefined;
  placeholder: string;
  action: string;
  children?: ReactNode;
}) {
  return (
    <form action={action} method="GET" className="flex w-full max-w-md items-center gap-2">
      <label className="relative w-full">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          type="search"
          name="q"
          defaultValue={defaultValue}
          placeholder={placeholder}
          aria-label={placeholder}
          className={cn(
            'h-9 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-sm outline-none',
            'placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
          )}
        />
      </label>
      <button
        type="submit"
        className={cn(
          'h-9 shrink-0 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground',
          'outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50',
        )}
      >
        Buscar
      </button>
      {children}
    </form>
  );
}

/**
 * Paginação no backend (spec §36): links GET preservando filtros/busca
 * (searchParams da página, menos `page`), com contagem real do total.
 * Só renderiza quando há mais de uma página.
 */
export function AdminPagination({
  page,
  pageSize,
  total,
  basePath,
  searchParams = {},
}: {
  page: number;
  pageSize: number;
  total: number;
  basePath: string;
  /** searchParams brutos da página RSC — preservados nos links, menos `page`. */
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;

  const href = (target: number) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      if (key === 'page') continue;
      if (Array.isArray(value)) {
        for (const item of value) params.append(key, item);
      } else if (value !== undefined) {
        params.append(key, value);
      }
    }
    if (target > 1) params.set('page', String(target));
    const query = params.toString();
    return query ? `${basePath}?${query}` : basePath;
  };

  return (
    <nav
      aria-label="Paginação"
      className="flex items-center justify-between gap-3 text-xs text-muted-foreground"
    >
      <span>
        {total} resultado{total === 1 ? '' : 's'} · página {page} de {pages}
      </span>
      <span className="flex gap-1">
        {page > 1 && (
          <Link
            href={href(page - 1)}
            className="rounded-lg border border-border px-3 py-1.5 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Anterior
          </Link>
        )}
        {page < pages && (
          <Link
            href={href(page + 1)}
            className="rounded-lg border border-border px-3 py-1.5 outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Próxima
          </Link>
        )}
      </span>
    </nav>
  );
}

const BADGE_VARIANTS: Record<string, 'default' | 'outline' | 'secondary' | 'destructive'> = {
  default: 'default',
  outline: 'outline',
  secondary: 'secondary',
  destructive: 'destructive',
};

export function AdminBadge({
  variant = 'outline',
  children,
}: {
  variant?: 'default' | 'outline' | 'secondary' | 'destructive';
  children: ReactNode;
}) {
  return (
    <Badge variant={BADGE_VARIANTS[variant]} className="rounded-full px-2.5">
      {children}
    </Badge>
  );
}
