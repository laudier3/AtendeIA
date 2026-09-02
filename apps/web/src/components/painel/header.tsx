'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import {
  Bell,
  HelpCircle,
  LogOut,
  Menu as MenuIcon,
  Search,
  Settings,
  UserRound,
} from 'lucide-react';

import { cn } from '@atendeia/ui';
import { logoutAction } from '@/app/actions/auth';
import type { SessionUser } from '@/lib/auth';
import type { UnreadNotification } from '@/lib/analytics';
import { formatRelativeTime } from '@/lib/analytics-core';
import { initialsOf } from './labels';

/** Título da página derivado da rota atual. */
export function titleFor(pathname: string): string {
  if (pathname === '/painel') return 'Visão geral';
  if (pathname.startsWith('/painel/conversas/')) return 'Conversa';
  if (pathname.startsWith('/painel/conversas')) return 'Conversas';
  if (pathname.startsWith('/painel/leads')) return 'Leads';
  if (pathname.startsWith('/painel/relatorios')) return 'Relatórios';
  if (pathname.startsWith('/painel/integracoes')) return 'Integrações';
  if (pathname.startsWith('/painel/configuracoes')) return 'Configurações';
  if (pathname.startsWith('/painel/ajuda')) return 'Ajuda';
  return 'Painel';
}

const SEARCH_DEBOUNCE_MS = 400;

/** Itens do menu do usuário: só ícone (o nome fica em aria-label/title). */
const MENU_ICON_ITEM_CLASS =
  'flex size-9 items-center justify-center rounded-lg outline-none data-highlighted:bg-muted';

type PainelHeaderProps = {
  user: SessionUser;
  unread: UnreadNotification[];
  onMenuOpen: () => void;
};

/**
 * Header do painel: título da rota, busca com debounce (navega para
 * /painel/conversas?q=), sino de não lidas (dropdown real com dados do
 * banco) e menu do usuário (perfil/configurações/ajuda/sair — o sair é um
 * form de Server Action, sem JavaScript extra).
 */
export function PainelHeader({ user, unread, onMenuOpen }: PainelHeaderProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState('');
  const previousQuery = useRef('');
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const navigateSearch = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      router.push(
        trimmed ? `/painel/conversas?q=${encodeURIComponent(trimmed)}` : '/painel/conversas',
      );
    },
    [router],
  );

  // Debounce: navega 400ms após parar de digitar; nunca dispara na
  // montagem (previousQuery inicia igual ao estado).
  useEffect(() => {
    if (previousQuery.current === query) return;
    previousQuery.current = query;
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => navigateSearch(query), SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, [query, navigateSearch]);

  useEffect(
    () => () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    },
    [],
  );

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      navigateSearch(query);
    } else if (event.key === 'Escape') {
      setQuery('');
    }
  }

  const unreadLabel =
    unread.length === 0
      ? 'Notificações: nenhuma conversa não lida'
      : `Notificações: ${unread.length} ${unread.length === 1 ? 'conversa não lida' : 'conversas não lidas'}`;

  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur-xl">
      <div className="flex h-16 items-center gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8">
        <button
          type="button"
          onClick={onMenuOpen}
          aria-label="Abrir menu de navegação"
          title="Abrir menu de navegação"
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 lg:hidden"
        >
          <MenuIcon className="size-5" aria-hidden="true" />
        </button>

        <h1 className="min-w-0 truncate text-base font-semibold tracking-tight sm:text-lg">
          {titleFor(pathname)}
        </h1>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          <label className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Buscar conversas…"
              aria-label="Buscar conversas"
              className="h-9 w-36 rounded-lg border border-border bg-input/40 pl-9 pr-3 text-sm text-foreground outline-none transition-[width,border-color] placeholder:text-muted-foreground focus:w-44 focus:border-ring focus:ring-3 focus:ring-ring/30 sm:w-52 sm:focus:w-64 lg:w-64 lg:focus:w-80"
            />
          </label>

          <MenuPrimitive.Root>
            <MenuPrimitive.Trigger
              aria-label={unreadLabel}
              title="Notificações"
              className="relative flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[popup-open]:bg-muted data-[popup-open]:text-foreground"
            >
              <Bell className="size-5" aria-hidden="true" />
              {unread.length > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex min-w-4.5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-4 text-primary-foreground">
                  {unread.length > 9 ? '9+' : unread.length}
                </span>
              )}
            </MenuPrimitive.Trigger>
            <MenuPrimitive.Portal>
              <MenuPrimitive.Positioner align="end" sideOffset={8}>
                <MenuPrimitive.Popup className="w-80 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl outline-none">
                  <MenuPrimitive.Group>
                    <MenuPrimitive.GroupLabel className="px-2.5 py-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                      Não lidas
                    </MenuPrimitive.GroupLabel>
                  </MenuPrimitive.Group>
                  {unread.length === 0 ? (
                    <p className="px-2.5 py-8 text-center text-sm text-muted-foreground">
                      Nenhuma conversa não lida. 🎉
                    </p>
                  ) : (
                    <div className="max-h-72 overflow-y-auto">
                      {unread.map((conversation) => (
                        <MenuPrimitive.LinkItem
                          key={conversation.id}
                          href={`/painel/conversas/${conversation.id}`}
                          closeOnClick
                          className="flex flex-col gap-0.5 rounded-lg px-2.5 py-2 outline-none data-highlighted:bg-muted"
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium">
                              {conversation.contactName}
                            </span>
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {formatRelativeTime(conversation.lastMessageAt)}
                            </span>
                          </span>
                          <span className="line-clamp-2 text-xs text-muted-foreground">
                            {conversation.lastMessagePreview}
                          </span>
                        </MenuPrimitive.LinkItem>
                      ))}
                    </div>
                  )}
                  {unread.length > 0 && (
                    <>
                      <MenuPrimitive.Separator className="my-1.5 h-px bg-border" />
                      <MenuPrimitive.LinkItem
                        href="/painel/conversas?status=UNREAD"
                        closeOnClick
                        className="rounded-lg px-2.5 py-2 text-sm font-medium text-primary outline-none data-highlighted:bg-muted"
                      >
                        Ver todas as não lidas
                      </MenuPrimitive.LinkItem>
                    </>
                  )}
                </MenuPrimitive.Popup>
              </MenuPrimitive.Positioner>
            </MenuPrimitive.Portal>
          </MenuPrimitive.Root>

          <MenuPrimitive.Root>
            <MenuPrimitive.Trigger
              aria-label="Menu do usuário"
              title="Menu do usuário"
              className={cn(
                'flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary ring-1 ring-primary/25 outline-none transition-colors',
                'hover:bg-primary/25 focus-visible:ring-3 focus-visible:ring-ring/50 data-[popup-open]:bg-primary/25',
              )}
            >
              {initialsOf(user.name)}
            </MenuPrimitive.Trigger>
            <MenuPrimitive.Portal>
              <MenuPrimitive.Positioner align="end" sideOffset={8}>
                <MenuPrimitive.Popup className="w-60 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl outline-none">
                  <div className="border-b border-border px-3 py-2.5">
                    <p className="truncate text-sm font-medium">{user.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                  </div>
                  <MenuPrimitive.Separator className="my-1.5 h-px bg-border" />
                  <div className="grid grid-cols-4 gap-0.5 p-1">
                    <MenuPrimitive.LinkItem
                      href="/painel/configuracoes#perfil"
                      closeOnClick
                      aria-label="Meu perfil"
                      title="Meu perfil"
                      className={MENU_ICON_ITEM_CLASS}
                    >
                      <UserRound className="size-4 text-sky-400" aria-hidden="true" />
                    </MenuPrimitive.LinkItem>
                    <MenuPrimitive.LinkItem
                      href="/painel/configuracoes"
                      closeOnClick
                      aria-label="Configurações"
                      title="Configurações"
                      className={MENU_ICON_ITEM_CLASS}
                    >
                      <Settings className="size-4 text-amber-400" aria-hidden="true" />
                    </MenuPrimitive.LinkItem>
                    <MenuPrimitive.LinkItem
                      href="/painel/ajuda"
                      closeOnClick
                      aria-label="Ajuda"
                      title="Ajuda"
                      className={MENU_ICON_ITEM_CLASS}
                    >
                      <HelpCircle className="size-4 text-emerald-400" aria-hidden="true" />
                    </MenuPrimitive.LinkItem>
                    <MenuPrimitive.Item
                      render={<form action={logoutAction} />}
                      closeOnClick
                      className="outline-none data-highlighted:bg-muted"
                    >
                      <button
                        type="submit"
                        aria-label="Sair"
                        title="Sair"
                        className={cn(MENU_ICON_ITEM_CLASS, 'w-full text-destructive')}
                      >
                        <LogOut className="size-4" aria-hidden="true" />
                      </button>
                    </MenuPrimitive.Item>
                  </div>
                </MenuPrimitive.Popup>
              </MenuPrimitive.Positioner>
            </MenuPrimitive.Portal>
          </MenuPrimitive.Root>
        </div>
      </div>
    </header>
  );
}
