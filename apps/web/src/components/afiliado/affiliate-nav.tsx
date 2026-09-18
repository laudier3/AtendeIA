'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cn } from '@smartatende/ui';

export const AFFILIATE_NAV_ITEMS = [
  { href: '/afiliado', label: 'Visão geral', exact: true },
  { href: '/afiliado/indicacoes', label: 'Indicações' },
  { href: '/afiliado/ganhos', label: 'Ganhos' },
  { href: '/afiliado/saques', label: 'Saques' },
  { href: '/afiliado/chave-pix', label: 'Chave PIX' },
] as const;

/** Navegação horizontal do painel do afiliado (ativa pela rota atual). */
export function AffiliateNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Navegação do afiliado"
      className="flex gap-1 overflow-x-auto border-b border-border/60 pb-1"
    >
      {AFFILIATE_NAV_ITEMS.map((item) => {
        const active =
          'exact' in item && item.exact ? pathname === item.href : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'whitespace-nowrap rounded-lg px-3 py-2 text-xs font-medium outline-none transition-colors',
              'focus-visible:ring-3 focus-visible:ring-ring/50',
              active
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
