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
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await requireSuperAdmin();

  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b border-border/60 bg-card/40">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <Link
            href="/admin"
            className="flex items-center gap-2 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-xs font-bold text-primary-foreground">
              A
            </span>
            <span className="text-sm font-semibold">smartatende · Administração</span>
          </Link>
          <div className="flex items-center gap-3">
            <Link
              href="/painel"
              className="text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Voltar ao painel
            </Link>
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/15 text-[10px] font-semibold text-primary ring-1 ring-primary/25"
            >
              <UserAvatar avatarUrl={user.avatarUrl} name={user.name} />
            </span>
            <span className="hidden text-xs text-muted-foreground sm:block">{user.name}</span>
          </div>
        </div>
        <div className="mx-auto max-w-6xl px-4">
          <AdminNav />
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6">{children}</main>
    </div>
  );
}
