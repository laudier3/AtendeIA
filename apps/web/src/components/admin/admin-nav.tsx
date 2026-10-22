'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { LucideIcon } from 'lucide-react';
import {
  Banknote,
  Building2,
  CircleDollarSign,
  Handshake,
  HelpCircle,
  Layers,
  LayoutDashboard,
  Link2,
  MessageCircle,
  MessageSquareHeart,
  MessagesSquare,
  Percent,
  Receipt,
  Repeat,
  ScrollText,
  Settings2,
  Users,
} from 'lucide-react';

import { cn } from '@smartatende/ui';

/** Navegação da área /admin agrupada por domínio (hierarquia legível com
 * 16+ módulos). `exact` só na raiz; os grupos viram rótulos visuais na
 * sidebar (lg+) — no mobile a lista é uma faixa horizontal rolável. */
export const ADMIN_NAV_GROUPS: {
  label: string;
  items: { href: string; label: string; icon: LucideIcon; exact?: boolean }[];
}[] = [
  {
    // Sem rótulo: "Visão geral" se apresenta sozinha.
    label: '',
    items: [{ href: '/admin', label: 'Visão geral', icon: LayoutDashboard, exact: true }],
  },
  {
    label: 'Gestão',
    items: [
      { href: '/admin/financeiro', label: 'Financeiro', icon: CircleDollarSign },
      { href: '/admin/usuarios', label: 'Usuários', icon: Users },
      { href: '/admin/tenants', label: 'Tenants', icon: Building2 },
      { href: '/admin/assinaturas', label: 'Assinaturas', icon: Repeat },
      { href: '/admin/planos', label: 'Planos', icon: Layers },
    ],
  },
  {
    label: 'Afiliados',
    items: [
      { href: '/admin/afiliados', label: 'Afiliados', icon: Handshake },
      { href: '/admin/indicacoes', label: 'Indicações', icon: Link2 },
      { href: '/admin/comissoes', label: 'Comissões', icon: Percent },
      { href: '/admin/saques', label: 'Saques', icon: Banknote },
      { href: '/admin/pagamentos', label: 'Pagamentos', icon: Receipt },
    ],
  },
  {
    label: 'Operação',
    items: [
      { href: '/admin/conversas', label: 'Conversas', icon: MessagesSquare },
      { href: '/admin/whatsapp', label: 'WhatsApp', icon: MessageCircle },
      { href: '/admin/logs', label: 'Logs', icon: ScrollText },
    ],
  },
  {
    label: 'Suporte',
    items: [
      { href: '/admin/faq', label: 'FAQ Suporte', icon: HelpCircle },
      { href: '/admin/feedback', label: 'Feedback', icon: MessageSquareHeart },
    ],
  },
  {
    label: 'Sistema',
    items: [{ href: '/admin/configuracoes', label: 'Configurações', icon: Settings2 }],
  },
];

/** Navegação da área /admin (ativa pela rota atual). Faixa horizontal no
 * mobile; sidebar vertical agrupada em lg+. */
export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Navegação administrativa"
      className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-4 lg:overflow-visible lg:pb-0"
    >
      {ADMIN_NAV_GROUPS.map((group) => (
        <div
          key={group.label}
          className="flex shrink-0 items-center gap-1 lg:flex-col lg:items-stretch"
        >
          {group.label && (
            <span
              aria-hidden="true"
              className="select-none px-1 text-[10px] font-semibold tracking-wider text-muted-foreground/70 uppercase lg:px-2 lg:pt-2 lg:pb-1"
            >
              {group.label}
            </span>
          )}
          {group.items.map((item) => {
            const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium outline-none transition-colors lg:w-full lg:px-3 lg:py-2',
                  'focus-visible:ring-3 focus-visible:ring-ring/50',
                  active
                    ? 'bg-primary/10 text-primary ring-1 ring-primary/20 ring-inset'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
