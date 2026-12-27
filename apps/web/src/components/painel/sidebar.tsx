'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BarChart3,
  BrainCircuit,
  CalendarDays,
  ChevronsLeft,
  ChevronsRight,
  Handshake,
  LayoutDashboard,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Plug,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  StickyNote,
  Users,
  Wallet,
} from 'lucide-react';

import { cn } from '@smartatende/ui';
import type { SessionUser } from '@/lib/auth';
import { PwaInstallButton } from '@/components/shared/pwa-install-button';
import { UserAvatar } from './user-avatar';

// Cada item tem sua cor fixa de ícone (mesma linha de cores do header do
// painel) — o ícone fica colorido sempre, ativo ou não. Tom 600 no tema
// claro e 400 no escuro: contraste legível sobre os DOIS fundos da sidebar.
const NAV_ITEMS = [
  {
    href: '/painel',
    label: 'Visão geral',
    icon: LayoutDashboard,
    exact: true,
    color: 'text-sky-600 dark:text-sky-400',
  },
  {
    href: '/painel/conversas',
    label: 'Conversas',
    icon: MessagesSquare,
    exact: false,
    color: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    href: '/painel/agenda',
    label: 'Agenda',
    icon: CalendarDays,
    exact: false,
    color: 'text-violet-600 dark:text-violet-400',
  },
  {
    href: '/painel/leads',
    label: 'Inteligência Comercial',
    icon: Users,
    exact: false,
    color: 'text-amber-600 dark:text-amber-400',
  },
  {
    href: '/painel/campanhas',
    label: 'Marketing Autônomo',
    icon: Megaphone,
    exact: false,
    color: 'text-rose-600 dark:text-rose-400',
    // Fase 8 (spec §35): só papéis de gestão enviam e-mails de marketing.
    roles: ['OWNER', 'ADMIN', 'MANAGER'],
  },
  {
    href: '/painel/inteligencia',
    label: 'Central de Inteligência',
    icon: BrainCircuit,
    exact: false,
    color: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    href: '/painel/relatorios',
    label: 'Relatórios',
    icon: BarChart3,
    exact: false,
    color: 'text-cyan-600 dark:text-cyan-400',
  },
  {
    // Anotações pessoais (Note Taking PWA, nov/2026): dados só no
    // navegador — nunca do banco da clínica.
    href: '/painel/anotacoes',
    label: 'Anotações',
    icon: StickyNote,
    exact: false,
    color: 'text-teal-600 dark:text-teal-400',
  },
  {
    href: '/painel/avaliacoes',
    label: 'Avaliações',
    icon: Star,
    exact: false,
    color: 'text-amber-600 dark:text-amber-400',
    // Avaliações dos clientes: só papéis de gestão (spec de evolução §5).
    roles: ['OWNER', 'ADMIN', 'MANAGER'],
  },
  {
    href: '/painel/ia',
    label: 'IA',
    icon: Sparkles,
    exact: false,
    color: 'text-fuchsia-600 dark:text-fuchsia-400',
  },
  {
    href: '/painel/autonomia',
    label: 'Autonomia',
    icon: SlidersHorizontal,
    exact: false,
    color: 'text-orange-600 dark:text-orange-400',
    // Configuração de autonomia: papéis de gestão.
    roles: ['OWNER', 'ADMIN', 'MANAGER'],
  },
  {
    href: '/painel/integracoes',
    label: 'Integrações',
    icon: Plug,
    exact: false,
    color: 'text-indigo-600 dark:text-indigo-400',
  },
  {
    href: '/painel/financeiro',
    label: 'Financeiro',
    icon: Wallet,
    exact: false,
    color: 'text-orange-600 dark:text-orange-400',
    // Fase 11+: só papéis de gestão gerenciam cobranças, faturas e cartões.
    roles: ['OWNER', 'ADMIN', 'MANAGER'],
  },
  {
    href: '/painel/configuracoes',
    label: 'Configurações',
    icon: Settings,
    exact: false,
    color: 'text-teal-600 dark:text-teal-400',
  },
  // Programa de afiliados (spec §22): área própria fora de /painel.
  {
    href: '/afiliado',
    label: 'Afiliados',
    icon: Handshake,
    exact: false,
    color: 'text-lime-600 dark:text-lime-400',
  },
] as const;

type SidebarContentProps = {
  user: SessionUser;
  unreadCount: number;
  /** Notificações do sistema (agendamentos da IA) — badge PRÓPRIO do item
   * Agenda; NÃO somar no badge de Conversas (o total fica só no sino). */
  notificationsCount: number;
  collapsed: boolean;
  /** Botão recolher/expandir; ausente no drawer mobile. */
  onToggleCollapse?: () => void;
  /** Fecha o drawer mobile ao navegar. */
  onNavigate?: () => void;
};

/**
 * Conteúdo da sidebar (marca, navegação, perfil) — reutilizado no aside
 * desktop e no drawer mobile. Item ativo destaca por rota (exata na raiz,
 * prefixo nas demais); em modo recolhido o rótulo vira sr-only (acessível)
 * e os badges de não lidas continuam anunciados.
 */
export function SidebarContent({
  user,
  unreadCount,
  notificationsCount,
  collapsed,
  onToggleCollapse,
  onNavigate,
}: SidebarContentProps) {
  const pathname = usePathname();

  const isActive = (href: string, exact: boolean): boolean =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <>
      <div
        className={cn(
          'flex h-16 shrink-0 items-center gap-2.5 border-b border-sidebar-border',
          collapsed ? 'justify-center px-2' : 'px-4',
        )}
      >
        <Link
          href="/painel"
          {...(onNavigate ? { onClick: onNavigate } : {})}
          className="flex min-w-0 items-center gap-2.5"
          aria-label="smartatende — ir para a visão geral"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-md shadow-primary/30">
            <MessageCircle className="size-4" aria-hidden="true" />
          </span>
          {!collapsed && <span className="truncate font-semibold tracking-tight">smartatende</span>}
        </Link>

        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
            title={collapsed ? 'Expandir menu' : 'Recolher menu'}
            className={cn(
              'flex size-8 shrink-0 items-center justify-center rounded-lg text-sidebar-foreground/60 transition-colors outline-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
              collapsed ? 'ml-0' : 'ml-auto',
            )}
          >
            {collapsed ? (
              <ChevronsRight className="size-4" aria-hidden="true" />
            ) : (
              <ChevronsLeft className="size-4" aria-hidden="true" />
            )}
          </button>
        )}
      </div>

      <nav aria-label="Menu principal" className="flex-1 space-y-1 overflow-y-auto p-3">
        {NAV_ITEMS.map((item) => {
          // Item restrito por papel (Campanhas): some para quem não gere.
          if ('roles' in item && !(item.roles as readonly string[]).includes(user.tenant.role)) {
            return null;
          }
          const active = isActive(item.href, item.exact);
          return (
            <Link
              key={item.href}
              href={item.href}
              {...(onNavigate ? { onClick: onNavigate } : {})}
              {...(active ? { 'aria-current': 'page' as const } : {})}
              {...(collapsed ? { title: item.label } : {})}
              className={cn(
                'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium outline-none transition-colors',
                'focus-visible:ring-3 focus-visible:ring-ring/50',
                active
                  ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                  : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
              )}
            >
              <item.icon className={cn('size-5 shrink-0', item.color)} aria-hidden="true" />
              <span className={cn('min-w-0 flex-1 truncate', collapsed && 'sr-only')}>
                {item.label}
              </span>
              {item.href === '/painel/conversas' && unreadCount > 0 && (
                <span
                  className={cn(
                    'min-w-5 rounded-full bg-primary px-1.5 py-0.5 text-center text-[11px] font-bold text-primary-foreground',
                    collapsed && 'sr-only',
                  )}
                >
                  {unreadCount}
                </span>
              )}
              {item.href === '/painel/agenda' && notificationsCount > 0 && (
                <span
                  className={cn(
                    'min-w-5 rounded-full bg-primary px-1.5 py-0.5 text-center text-[11px] font-bold text-primary-foreground',
                    collapsed && 'sr-only',
                  )}
                >
                  {notificationsCount}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Instalar app (PWA): só aparece quando o navegador oferece —
          também visível no menu mobile (drawer usa o mesmo conteúdo). */}
      <div className="shrink-0 border-t border-sidebar-border p-2">
        <PwaInstallButton />
      </div>

      <div className="shrink-0 border-t border-sidebar-border p-3">
        <Link
          href="/painel/configuracoes"
          {...(onNavigate ? { onClick: onNavigate } : {})}
          title="Meu perfil e configurações"
          className={cn(
            'flex items-center gap-3 rounded-lg p-2 outline-none transition-colors',
            'hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50',
            collapsed && 'justify-center',
          )}
        >
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary ring-1 ring-primary/25"
          >
            <UserAvatar avatarUrl={user.avatarUrl} name={user.name} />
          </span>
          {!collapsed && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{user.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
            </span>
          )}
        </Link>
      </div>
    </>
  );
}
