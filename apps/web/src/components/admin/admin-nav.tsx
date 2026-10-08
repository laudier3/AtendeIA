'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cn } from '@smartatende/ui';

export const ADMIN_NAV_ITEMS = [
  { href: '/admin', label: 'Visão geral', exact: true },
  { href: '/admin/financeiro', label: 'Financeiro' },
  { href: '/admin/usuarios', label: 'Usuários' },
  { href: '/admin/tenants', label: 'Tenants' },
  { href: '/admin/assinaturas', label: 'Assinaturas' },
  { href: '/admin/planos', label: 'Planos' },
  { href: '/admin/faq', label: 'FAQ Suporte' },
  { href: '/admin/afiliados', label: 'Afiliados' },
  { href: '/admin/indicacoes', label: 'Indicações' },
  { href: '/admin/comissoes', label: 'Comissões' },
  { href: '/admin/saques', label: 'Saques' },
  { href: '/admin/pagamentos', label: 'Pagamentos' },
  { href: '/admin/conversas', label: 'Conversas' },
  { href: '/admin/whatsapp', label: 'WhatsApp' },
  { href: '/admin/logs', label: 'Logs' },
  { href: '/admin/configuracoes', label: 'Configurações' },
] as const;

/** Navegação horizontal da área /admin (ativa pela rota atual). */
export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Navegação administrativa"
      className="flex gap-1 overflow-x-auto border-b border-border/60 pb-1"
    >
      {ADMIN_NAV_ITEMS.map((item) => {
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
