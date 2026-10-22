'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cn } from '@smartatende/ui';

/** Navegação da área /admin agrupada por domínio (hierarquia legível com
 * 16+ módulos). `exact` só na raiz; os grupos viram rótulos visuais
 * (sr-only no mobile estreito — a lista continua rolável). */
export const ADMIN_NAV_GROUPS: {
  label: string;
  items: { href: string; label: string; exact?: boolean }[];
}[] = [
  {
    // Sem rótulo: "Visão geral" se apresenta sozinha.
    label: '',
    items: [{ href: '/admin', label: 'Visão geral', exact: true }],
  },
  {
    label: 'Gestão',
    items: [
      { href: '/admin/financeiro', label: 'Financeiro' },
      { href: '/admin/usuarios', label: 'Usuários' },
      { href: '/admin/tenants', label: 'Tenants' },
      { href: '/admin/assinaturas', label: 'Assinaturas' },
      { href: '/admin/planos', label: 'Planos' },
    ],
  },
  {
    label: 'Afiliados',
    items: [
      { href: '/admin/afiliados', label: 'Afiliados' },
      { href: '/admin/indicacoes', label: 'Indicações' },
      { href: '/admin/comissoes', label: 'Comissões' },
      { href: '/admin/saques', label: 'Saques' },
      { href: '/admin/pagamentos', label: 'Pagamentos' },
    ],
  },
  {
    label: 'Operação',
    items: [
      { href: '/admin/conversas', label: 'Conversas' },
      { href: '/admin/whatsapp', label: 'WhatsApp' },
      { href: '/admin/logs', label: 'Logs' },
    ],
  },
  {
    label: 'Suporte',
    items: [
      { href: '/admin/faq', label: 'FAQ Suporte' },
      { href: '/admin/feedback', label: 'Feedback' },
    ],
  },
  {
    label: 'Sistema',
    items: [{ href: '/admin/configuracoes', label: 'Configurações' }],
  },
];

/** Navegação horizontal da área /admin (ativa pela rota atual). */
export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Navegação administrativa"
      className="flex gap-3 overflow-x-auto border-b border-border/60 pb-1"
    >
      {ADMIN_NAV_GROUPS.map((group) => (
        <span key={group.label} className="flex shrink-0 items-center gap-1">
          {group.label && (
            <span
              aria-hidden="true"
              className="hidden select-none px-1 text-[10px] font-semibold tracking-wider text-muted-foreground/70 uppercase md:inline"
            >
              {group.label}
            </span>
          )}
          {group.items.map((item) => {
            const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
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
        </span>
      ))}
    </nav>
  );
}
