import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { AffiliateNav } from '@/components/afiliado/affiliate-nav';
import { UserAvatar } from '@/components/painel/user-avatar';
import { getCurrentUser } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'Afiliados — smartatende', template: '%s — Afiliados' },
};

/**
 * Layout da área /afiliado: gate de SESSÃO no servidor (a afiliação em si
 * é verificada por página — a página "participar" fica acessível a todo
 * usuário autenticado). Dados do afiliado são sempre derivados da sessão.
 */
export default async function AffiliateLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');

  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b border-border/60 bg-card/40">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <Link
            href="/afiliado"
            className="flex items-center gap-2 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-xs font-bold text-primary-foreground">
              A
            </span>
            <span className="text-sm font-semibold">smartatende · Afiliados</span>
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
          <AffiliateNav />
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6">{children}</main>
    </div>
  );
}
