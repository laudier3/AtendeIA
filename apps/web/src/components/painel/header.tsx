'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import {
  Bell,
  HelpCircle,
  LogOut,
  Menu as MenuIcon,
  MessageSquareHeart,
  Search,
  Settings,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { ThemeToggle } from '@/components/shared/theme-toggle';
import { dispatchOpenFeedback } from '@/components/shared/feedback-dialog';

import { cn } from '@smartatende/ui';
import { logoutAction } from '@/app/actions/auth';
import {
  bindNotificationSoundGesture,
  playNotificationChime,
} from '@/lib/audio/notification-sound';
import { shouldPlayNotificationSound } from '@/lib/audio/notification-sound-core';
import type { SessionUser } from '@/lib/auth';
import type { UnreadNotification } from '@/lib/analytics';
import type { UnreadAppNotification } from '@/lib/notifications-core';
import { formatRelativeTime } from '@/lib/analytics-core';
import { UserAvatar } from './user-avatar';

/** Título da página derivado da rota atual. */
export function titleFor(pathname: string): string {
  if (pathname === '/painel') return 'Visão geral';
  if (pathname.startsWith('/painel/conversas/')) return 'Conversa';
  if (pathname.startsWith('/painel/conversas')) return 'Conversas';
  if (pathname.startsWith('/painel/agenda')) return 'Agenda';
  if (pathname.startsWith('/painel/leads')) return 'Leads';
  if (pathname.startsWith('/painel/campanhas')) return 'Campanhas';
  if (pathname.startsWith('/painel/relatorios')) return 'Relatórios';
  if (pathname.startsWith('/painel/integracoes')) return 'Integrações';
  if (pathname.startsWith('/painel/configuracoes')) return 'Configurações';
  if (pathname.startsWith('/painel/ajuda')) return 'Ajuda';
  return 'Painel';
}

const SEARCH_DEBOUNCE_MS = 400;

/** Intervalo do polling de não lidas do sino (ms). */
const NOTIFICATION_POLL_MS = 15_000;

/** `UnreadNotification` no fio JSON: a data chega como ISO string. */
type UnreadNotificationJson = Omit<UnreadNotification, 'lastMessageAt'> & {
  lastMessageAt: string;
};

/** `UnreadAppNotification` no fio JSON: a data chega como ISO string. */
type AppNotificationJson = Omit<UnreadAppNotification, 'createdAt'> & {
  createdAt: string;
};

/** O sino tem DUAS fontes: conversas não lidas + notificações do sistema. */
type BellData = { unread: UnreadNotification[]; notifications: UnreadAppNotification[] };

/**
 * Não lidas pela rota de polling. Devolve 'expired' em 401 (sessão caiu)
 * e lança em qualquer outro erro — o chamador decide o que fazer.
 */
async function fetchBellData(): Promise<'expired' | BellData> {
  const response = await fetch('/api/painel/notifications', { cache: 'no-store' });
  if (response.status === 401) return 'expired';
  if (!response.ok) throw new Error(`GET /api/painel/notifications → ${response.status}`);
  const data = (await response.json()) as {
    unread: UnreadNotificationJson[];
    notifications: AppNotificationJson[];
  };
  return {
    unread: data.unread.map((item) => ({ ...item, lastMessageAt: new Date(item.lastMessageAt) })),
    notifications: data.notifications.map((item) => ({
      ...item,
      createdAt: new Date(item.createdAt),
    })),
  };
}

/** Itens do menu do usuário: só ícone (o nome fica em aria-label/title). */
const MENU_ICON_ITEM_CLASS =
  'flex size-9 items-center justify-center rounded-lg outline-none data-highlighted:bg-muted';

type PainelHeaderProps = {
  user: SessionUser;
  unread: UnreadNotification[];
  /** Notificações do sistema (agendamentos da IA) — seção própria do
   * dropdown; o badge do sino soma com as conversas (TOTAL). */
  appNotifications: UnreadAppNotification[];
  onMenuOpen: () => void;
};

/**
 * Header do painel: título da rota, busca com debounce (navega para
 * /painel/conversas?q=), sino de não lidas (dropdown real com dados do
 * banco: conversas + notificações do sistema) e menu do usuário
 * (perfil/configurações/ajuda/sair — o sair é um form de Server Action,
 * sem JavaScript extra).
 */
export function PainelHeader({
  user,
  unread: initialUnread,
  appNotifications: initialAppNotifications,
  onMenuOpen,
}: PainelHeaderProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState('');
  const previousQuery = useRef('');
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Não lidas: o servidor dá o estado inicial (SSR); o polling atualiza ao
  // vivo. A contagem anterior vive em ref (não em estado) para a comparação
  // som/anúncio nunca depender do ciclo de render. O ref guarda o TOTAL
  // (conversas + notificações) — badge, aria e som usam o mesmo número.
  const [unread, setUnread] = useState<UnreadNotification[]>(initialUnread);
  const [appNotifications, setAppNotifications] =
    useState<UnreadAppNotification[]>(initialAppNotifications);
  const [announcement, setAnnouncement] = useState('');
  const previousTotalCount = useRef(initialUnread.length + initialAppNotifications.length);

  // Aplica o estado do sino: som/anúncio SÓ quando o TOTAL aumenta
  // (shouldPlayNotificationSound). Compartilhada pelo polling E pelo
  // marcar-como-lida ao abrir o sino (nesse caso a contagem cai — silêncio).
  const applyBellData = useCallback((next: BellData) => {
    const prevTotal = previousTotalCount.current;
    const nextTotal = next.unread.length + next.notifications.length;
    previousTotalCount.current = nextTotal;
    setUnread(next.unread);
    setAppNotifications(next.notifications);
    if (shouldPlayNotificationSound(prevTotal, nextTotal)) {
      const delta = nextTotal - prevTotal;
      // O total entra na frase: aumentos seguidos geram texto diferente
      // (o React descartaria estado igual e o leitor de tela não
      // re-anunciaria).
      setAnnouncement(
        delta === 1
          ? `Nova notificação (total: ${nextTotal})`
          : `${delta} novas notificações (total: ${nextTotal})`,
      );
      void playNotificationChime();
    }
  }, []);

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

  // Navegação re-renderiza o layout com não lidas frescas do servidor:
  // re-sincroniza o estado SEM som — som é só para chegada ao vivo via
  // polling. (A sidebar também só atualiza na navegação — consistente.)
  // Padrão oficial de "ajustar estado quando props mudam": setState durante
  // o render (não em efeito — a regra react-hooks/set-state-in-effect veta)
  // — o React re-renderiza antes do commit.
  const [previousInitial, setPreviousInitial] = useState({
    unread: initialUnread,
    appNotifications: initialAppNotifications,
  });
  if (
    previousInitial.unread !== initialUnread ||
    previousInitial.appNotifications !== initialAppNotifications
  ) {
    setPreviousInitial({ unread: initialUnread, appNotifications: initialAppNotifications });
    previousTotalCount.current = initialUnread.length + initialAppNotifications.length;
    setUnread(initialUnread);
    setAppNotifications(initialAppNotifications);
  }

  // Polling leve do feed de não lidas — SEM pausa com a aba oculta
  // (decisão do usuário: o som avisa mesmo fora do painel; o navegador
  // pode espaçar o ciclo para ~1 min em abas de fundo). Sessão expirada
  // (401) para o polling de vez; erro de rede fica para o próximo ciclo.
  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let stream: EventSource | null = null;

    const stop = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (stream) {
        stream.close();
        stream = null;
      }
    };

    const poll = async () => {
      if (inFlight) return; // nunca sobrepor ciclos
      inFlight = true;
      try {
        const result = await fetchBellData();
        if (stopped) return;
        if (result === 'expired') {
          stopped = true; // sessão expirada: nunca mais pollar
          stop();
          return;
        }
        applyBellData(result);
      } catch {
        // Rede fora ou 5xx: silencioso — o próximo ciclo tenta de novo.
      } finally {
        inFlight = false;
      }
    };

    void poll();
    timer = setInterval(() => void poll(), NOTIFICATION_POLL_MS);

    // Stream SSE do sino: cada evento relevante do canal do tenant
    // (mensagem nova, marcar como lida, agendamento, exclusão) vira
    // refetch NA HORA — o polling de 15s permanece como fallback.
    // EventSource re-conecta sozinho; `expired` é evento terminal do
    // servidor — fecha o stream com a mesma semântica do 401 do poll.
    stream = new EventSource('/api/painel/notifications/stream');
    stream.onmessage = () => void poll();
    stream.addEventListener('expired', () => {
      stopped = true; // sessão expirada: nunca mais pollar
      stop();
    });

    return () => {
      stopped = true;
      stop();
    };
  }, [applyBellData]);

  // Abrir o sino = visualizar as notificações = marcar como lida
  // (decisão do usuário). O POST transiciona TODAS as UNREAD → OPEN no
  // servidor (AWAITING_HUMAN/HUMAN_ACTIVE persistem — exigem ação
  // humana), marca as notificações do sistema como lidas e devolve as
  // listas frescas; aplicar direto evita esperar o ciclo de polling de 15s.
  // Guarda de requisição em voo: reaberturas rápidas não empilham POSTs.
  const markReadInFlight = useRef(false);
  const markNotificationsRead = useCallback(async () => {
    if (markReadInFlight.current) return;
    markReadInFlight.current = true;
    try {
      const response = await fetch('/api/painel/notifications', { method: 'POST' });
      if (!response.ok) return; // 401: polling já para; rede: próximo ciclo corrige
      const data = (await response.json()) as {
        unread: UnreadNotificationJson[];
        notifications: AppNotificationJson[];
      };
      applyBellData({
        unread: data.unread.map((item) => ({
          ...item,
          lastMessageAt: new Date(item.lastMessageAt),
        })),
        notifications: data.notifications.map((item) => ({
          ...item,
          createdAt: new Date(item.createdAt),
        })),
      });
    } catch {
      // Silencioso — o polling de 15s corrige no próximo ciclo.
    } finally {
      markReadInFlight.current = false;
    }
  }, [applyBellData]);

  // Autoplay: o AudioContext só é criado/retomado após o primeiro gesto.
  useEffect(() => {
    bindNotificationSoundGesture();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      navigateSearch(query);
    } else if (event.key === 'Escape') {
      setQuery('');
    }
  }

  // TOTAL do sino (conversas + notificações) — badge, aria e som usam o
  // mesmo número para nunca divergirem.
  const total = unread.length + appNotifications.length;
  const unreadLabel =
    total === 0
      ? 'Notificações: nenhuma não lida'
      : `Notificações: ${total} ${total === 1 ? 'não lida' : 'não lidas'}`;

  // Conteúdo do dropdown congelado na ABERTURA: abrir marca tudo como
  // lido (badge e banco zeram na hora), mas o popup continua mostrando
  // o que havia — sem o snapshot o usuário veria a lista esvaziar diante
  // dos olhos e nunca conseguiria ler as notificações. Estado (e não
  // ref): o setState na abertura/reabertura re-renderiza o popup com o
  // conteúdo certo — um ref deixaria o menu reaberto com os children do
  // render anterior.
  const [popupSnapshot, setPopupSnapshot] = useState<{
    unread: UnreadNotification[];
    appNotifications: UnreadAppNotification[];
  } | null>(null);
  const popupData = popupSnapshot ?? { unread, appNotifications };
  const popupTotal = popupData.unread.length + popupData.appNotifications.length;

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

        {/* Anúncio ao vivo para leitores de tela (mesmo caminho do som). */}
        <p className="sr-only" aria-live="polite" role="status">
          {announcement}
        </p>

        <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
          {/* Atalho do super admin para o painel administrativo — visível
           * SÓ para SUPER_ADMIN (papel global da sessão, nunca do tenant). */}
          {user.globalRole === 'SUPER_ADMIN' && (
            <Link
              href="/admin"
              aria-label="Painel administrativo"
              title="Painel administrativo"
              className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <ShieldCheck className="size-5" aria-hidden="true" />
            </Link>
          )}
          <ThemeToggle />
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

          <MenuPrimitive.Root
            onOpenChange={(open) => {
              if (open) {
                setPopupSnapshot({ unread, appNotifications });
                // Visualizar o sino marca como lida (só quando há não lidas).
                if (total > 0) void markNotificationsRead();
              } else {
                setPopupSnapshot(null);
              }
            }}
          >
            <MenuPrimitive.Trigger
              aria-label={unreadLabel}
              title="Notificações"
              className="relative flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[popup-open]:bg-muted data-[popup-open]:text-foreground"
            >
              <Bell className="size-5" aria-hidden="true" />
              {total > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex min-w-4.5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-4 text-primary-foreground">
                  {total > 9 ? '9+' : total}
                </span>
              )}
            </MenuPrimitive.Trigger>
            <MenuPrimitive.Portal>
              <MenuPrimitive.Positioner align="end" sideOffset={8}>
                <MenuPrimitive.Popup className="w-80 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl outline-none">
                  {popupTotal === 0 ? (
                    <p className="px-2.5 py-8 text-center text-sm text-muted-foreground">
                      Nenhuma notificação. 🎉
                    </p>
                  ) : (
                    <div className="max-h-80 overflow-y-auto">
                      {popupData.appNotifications.length > 0 && (
                        <MenuPrimitive.Group>
                          <MenuPrimitive.GroupLabel className="px-2.5 py-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                            Agendamentos
                          </MenuPrimitive.GroupLabel>
                          {popupData.appNotifications.map((notification) => (
                            <MenuPrimitive.LinkItem
                              key={notification.id}
                              href={notification.link ?? '/painel/agenda'}
                              closeOnClick
                              className="flex flex-col gap-0.5 rounded-lg px-2.5 py-2 outline-none data-highlighted:bg-muted"
                            >
                              <span className="flex items-center justify-between gap-2">
                                <span className="truncate text-sm font-medium">
                                  {notification.title}
                                </span>
                                <span className="shrink-0 text-[11px] text-muted-foreground">
                                  {formatRelativeTime(notification.createdAt)}
                                </span>
                              </span>
                              <span className="line-clamp-2 text-xs text-muted-foreground">
                                {notification.body}
                              </span>
                            </MenuPrimitive.LinkItem>
                          ))}
                        </MenuPrimitive.Group>
                      )}
                      {popupData.unread.length > 0 && (
                        <MenuPrimitive.Group>
                          <MenuPrimitive.GroupLabel className="px-2.5 py-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                            Não lidas
                          </MenuPrimitive.GroupLabel>
                          {popupData.unread.map((conversation) => (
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
                          <MenuPrimitive.Separator className="my-1.5 h-px bg-border" />
                          <MenuPrimitive.LinkItem
                            href="/painel/conversas?status=UNREAD"
                            closeOnClick
                            className="rounded-lg px-2.5 py-2 text-sm font-medium text-primary outline-none data-highlighted:bg-muted"
                          >
                            Ver todas as não lidas
                          </MenuPrimitive.LinkItem>
                        </MenuPrimitive.Group>
                      )}
                    </div>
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
              <UserAvatar avatarUrl={user.avatarUrl} name={user.name} />
            </MenuPrimitive.Trigger>
            <MenuPrimitive.Portal>
              <MenuPrimitive.Positioner align="end" sideOffset={8}>
                <MenuPrimitive.Popup className="w-60 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl outline-none">
                  <div className="border-b border-border px-3 py-2.5">
                    <p className="truncate text-sm font-medium">{user.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                  </div>
                  <MenuPrimitive.Separator className="my-1.5 h-px bg-border" />
                  <div className="grid grid-cols-5 gap-0.5 p-1">
                    <MenuPrimitive.LinkItem
                      href="/painel/configuracoes#perfil"
                      closeOnClick
                      aria-label="Meu perfil"
                      title="Meu perfil"
                      className={MENU_ICON_ITEM_CLASS}
                    >
                      <UserRound
                        className="size-4 text-sky-600 dark:text-sky-400"
                        aria-hidden="true"
                      />
                    </MenuPrimitive.LinkItem>
                    <MenuPrimitive.LinkItem
                      href="/painel/configuracoes"
                      closeOnClick
                      aria-label="Configurações"
                      title="Configurações"
                      className={MENU_ICON_ITEM_CLASS}
                    >
                      <Settings
                        className="size-4 text-amber-600 dark:text-amber-400"
                        aria-hidden="true"
                      />
                    </MenuPrimitive.LinkItem>
                    <MenuPrimitive.LinkItem
                      href="/painel/ajuda"
                      closeOnClick
                      aria-label="Ajuda"
                      title="Ajuda"
                      className={MENU_ICON_ITEM_CLASS}
                    >
                      <HelpCircle
                        className="size-4 text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                    </MenuPrimitive.LinkItem>
                    <MenuPrimitive.Item
                      closeOnClick
                      onClick={() => dispatchOpenFeedback()}
                      aria-label="Enviar feedback"
                      title="Enviar feedback"
                      className={MENU_ICON_ITEM_CLASS}
                    >
                      <MessageSquareHeart
                        className="size-4 text-fuchsia-600 dark:text-fuchsia-400"
                        aria-hidden="true"
                      />
                    </MenuPrimitive.Item>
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
