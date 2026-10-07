'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { X } from 'lucide-react';

import { cn } from '@smartatende/ui';
import type { SessionUser } from '@/lib/auth';
import type { UnreadNotification } from '@/lib/analytics';
import type { UnreadAppNotification } from '@/lib/notifications-core';
import { PainelHeader } from './header';
import { SidebarContent } from './sidebar';
import { TourModal } from './tour-modal';

const SIDEBAR_STORAGE_KEY = 'smartatende.sidebar';

/** Drawer mobile da navegação (overlay + painel, Escape/overlay fecham). */
function MobileDrawer({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => closeButtonRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 lg:hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Menu de navegação"
    >
      <button
        type="button"
        aria-label="Fechar menu de navegação"
        onClick={onClose}
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
      />
      <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-sidebar shadow-2xl">
        <button
          ref={closeButtonRef}
          type="button"
          onClick={onClose}
          aria-label="Fechar menu de navegação"
          className="absolute right-3 top-4 z-10 flex size-8 items-center justify-center rounded-lg text-sidebar-foreground/60 outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
        {children}
      </div>
    </div>
  );
}

type PainelShellProps = {
  user: SessionUser;
  unread: UnreadNotification[];
  /** Notificações do sistema (agendamentos da IA) — badge próprio da
   * Agenda + seção do sino; o header soma com as conversas no badge. */
  appNotifications: UnreadAppNotification[];
  children: ReactNode;
};

/**
 * Casca do painel: sidebar fixa à esquerda (colapsável no desktop,
 * drawer no mobile), header sticky e conteúdo. O estado de colapso
 * persiste em localStorage; navegação pelo menu fecha o drawer.
 */
export function PainelShell({ user, unread, appNotifications, children }: PainelShellProps) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  // Preferência de colapso vem do localStorage (após hidratação, para
  // nunca divergir do HTML do servidor).
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'collapsed') {
        setCollapsed(true);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  // Toda navegação fecha o drawer mobile.
  useEffect(() => {
    const raf = requestAnimationFrame(() => setMobileOpen(false));
    return () => cancelAnimationFrame(raf);
  }, [pathname]);

  const toggleCollapsed = useCallback(() => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? 'collapsed' : 'expanded');
    } catch {
      // Armazenamento indisponível (modo anônimo): só esta sessão perde.
    }
  }, [collapsed]);

  const openMobile = useCallback(() => setMobileOpen(true), []);
  const closeMobile = useCallback(() => setMobileOpen(false), []);

  return (
    <div className="min-h-dvh bg-background">
      <a
        href="#conteudo"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:font-medium focus:text-primary-foreground"
      >
        Pular para o conteúdo
      </a>

      <div className="flex">
        <aside
          className={cn(
            'sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-sidebar-border bg-sidebar transition-[width] duration-300 lg:flex',
            collapsed ? 'w-[72px]' : 'w-64',
          )}
        >
          <SidebarContent
            user={user}
            unreadCount={unread.length}
            notificationsCount={appNotifications.length}
            collapsed={collapsed}
            onToggleCollapse={toggleCollapsed}
          />
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <PainelHeader
            user={user}
            unread={unread}
            appNotifications={appNotifications}
            onMenuOpen={openMobile}
          />
          <main
            id="conteudo"
            className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8"
          >
            {children}
          </main>
        </div>
      </div>

      <MobileDrawer open={mobileOpen} onClose={closeMobile}>
        <SidebarContent
          user={user}
          unreadCount={unread.length}
          notificationsCount={appNotifications.length}
          collapsed={false}
          onNavigate={closeMobile}
        />
      </MobileDrawer>

      {/* Onboarding: primeira visita ao painel neste navegador. O próprio
          componente decide se mostra (localStorage) — aqui é só a montagem. */}
      <TourModal />
    </div>
  );
}
