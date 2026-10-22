import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { AdminNav } from '@/components/admin/admin-nav';
import { UserAvatar } from '@/components/painel/user-avatar';
import { requireSuperAdmin } from '@/lib/admin/authz';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'Administração — smartatende', template: '%s — Administração' },
};

/**
 * Layout da área /admin (spec §3): gate SERVIDOR com papel GLOBAL
 * SUPER_ADMIN em toda rota abaixo de /admin. Papéis de tenant nunca
 * entram — sem sessão redireciona ao login; sem papel, 404.
 *
 * Casca modernizada (out/2026): sidebar fixa com a navegação agrupada e o
 * perfil do admin no rodapé (lg+); no mobile vira uma faixa superior com
 * a mesma navegação rolável.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await requireSuperAdmin();

  return (
    <div className="min-h-dvh bg-background lg:flex">
      <aside className="sticky top-0 z-40 border-b border-border/60 bg-card/40 lg:flex lg:h-dvh lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <Link
            href="/admin"
            className="flex min-w-0 items-center gap-2.5 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-primary via-fuchsia-500 to-violet-600 text-xs font-bold text-white shadow-sm"
            >
              A
            </span>
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-sm font-semibold">smartatende</span>
              <span className="truncate text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                Administração
              </span>
            </span>
          </Link>
          <div className="flex items-center gap-2 lg:hidden">
            <Link
              href="/painel"
              className="rounded-lg px-2 py-1.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Voltar ao painel
            </Link>
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/15 text-[10px] font-semibold text-primary ring-1 ring-primary/25"
            >
              <UserAvatar avatarUrl={user.avatarUrl} name={user.name} />
            </span>
          </div>
        </div>

        <div className="px-3 pb-3 lg:flex-1 lg:overflow-y-auto lg:py-2">
          <AdminNav />
        </div>

        {/* Rodapé da sidebar: quem está logado + atalho de volta ao painel. */}
        <div className="hidden border-t border-border/60 p-3 lg:block">
          <div className="flex items-center gap-2.5 rounded-xl border border-border/60 bg-background/60 px-3 py-2.5">
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/15 text-[10px] font-semibold text-primary ring-1 ring-primary/25"
            >
              <UserAvatar avatarUrl={user.avatarUrl} name={user.name} />
            </span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-xs font-medium">{user.name}</span>
              <span className="block truncate text-[10px] text-muted-foreground">Super admin</span>
            </span>
          </div>
          <Link
            href="/painel"
            className="mt-2 flex h-8 items-center justify-center rounded-lg border border-border text-xs font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Voltar ao painel
          </Link>
        </div>
      </aside>

      <main className="mx-auto min-w-0 max-w-6xl flex-1 space-y-5 px-4 py-6 sm:px-6 lg:px-8">
        {children}
      </main>
    </div>
  );
}
