'use client';

import { useActionState, useEffect, useRef, useState, useTransition } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Badge, Button, buttonVariants, cn } from '@smartatende/ui';
import {
  CheckCircle2,
  CircleDashed,
  Loader2,
  QrCode,
  RefreshCw,
  TriangleAlert,
  Trash2,
  Unplug,
} from 'lucide-react';

import {
  connectEvolutionAction,
  deleteEvolutionAction,
  disconnectEvolutionAction,
  refreshEvolutionQrAction,
  type EvolutionActionState,
} from '@/app/actions/evolution';
import { formatBrPhone } from '@/lib/whatsapp/discovery';

/**
 * Card da integração Evolution (WhatsApp via QR Code — canal alternativo
 * à Cloud API da Meta). O estado vem do polling (5s) do endpoint próprio
 * e atualiza SEM recarregar a página: o QR expira (~45s) e o endpoint
 * renova preguiçosamente; escanear conecta e o CONNECTION_UPDATE do
 * webhook espelha o estado aqui. Nenhum secret do servidor chega a este
 * componente — só estado + QR (a credencial de pareamento que o dono
 * escaneia, de propósito). Todas as mutações são server actions com
 * gate de sessão/permissão/rate limit no backend.
 */

type EvolutionPollState = {
  configured: boolean;
  instance: null | {
    id: string;
    state: 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR';
    phone: string | null;
    name: string | null;
    lastError: string | null;
    qrGeneratedAt: string | null;
    qrCount: number;
  };
  qr: null | { base64: string; count: number; generatedAt: string };
};

/** QR do provedor expira em ~1 minuto; o card conta 45s e o polling renova. */
const QR_VISIBLE_MS = 45_000;

const POLL_INTERVAL_MS = 5_000;

export function EvolutionConnectCard({
  hasSubscription,
  reachedLimit,
}: {
  hasSubscription: boolean;
  /** Limite COMPARTILHADO com a Meta (whatsappNumbers do plano). */
  reachedLimit: boolean;
}) {
  const [poll, setPoll] = useState<EvolutionPollState | null>(null);
  const [pollError, setPollError] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);
  const [isRefreshing, startRefreshing] = useTransition();

  const [connectState, connectAction, isConnecting] = useActionState<
    EvolutionActionState,
    FormData
  >(connectEvolutionAction, {});
  const [disconnectState, disconnectAction, isDisconnecting] = useActionState<
    EvolutionActionState,
    FormData
  >(disconnectEvolutionAction, {});
  const [deleteState, deleteAction, isDeleting] = useActionState<EvolutionActionState, FormData>(
    deleteEvolutionAction,
    {},
  );

  // Polling do estado/QR — para quando o card desmonta (nenhum timer
  // vazando) e para de bater no servidor quando a sessão expira (401).
  const stopPolling = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function pollOnce() {
      try {
        const response = await fetch('/api/painel/evolution', { signal: controller.signal });
        if (response.status === 401) {
          stopPolling.current = true;
          return;
        }
        const data = (await response.json()) as EvolutionPollState;
        setPoll(data);
        setPollError(false);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          setPollError(true);
        }
      }
    }

    async function loop() {
      if (stopPolling.current) return;
      await pollOnce();
      timer = setTimeout(loop, POLL_INTERVAL_MS);
    }
    void loop();

    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, []);

  // Tique do countdown do QR (1s) — só enquanto há QR na tela.
  useEffect(() => {
    if (!poll?.qr) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [poll?.qr]);

  function handleRefreshQr() {
    startRefreshing(async () => {
      setRefreshMessage(null);
      const result = await refreshEvolutionQrAction();
      setRefreshMessage(result.message ?? null);
    });
  }

  const instance = poll?.instance ?? null;
  const qr = poll?.qr ?? null;

  // Config ausente no servidor: aviso honesto — o cliente não configura
  // env; o suporte do SaaS sim.
  if (poll && !poll.configured) {
    return (
      <div className="rounded-xl border border-border/60 bg-background/40 px-4 py-5">
        <p className="flex items-center gap-2 text-sm font-medium text-foreground">
          <QrCode className="size-4 text-muted-foreground" aria-hidden="true" />
          Conexão por QR Code indisponível
        </p>
        <p className="mt-1.5 text-sm text-muted-foreground">
          O servidor ainda não configurou a Evolution API. Fale com o suporte para habilitar este
          canal.
        </p>
      </div>
    );
  }

  // Sem instância: estado inicial (ou o admin removeu e o polling reflete).
  if (!instance) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl border border-border/60 bg-background/40 px-4 py-5">
        <p className="flex items-center gap-2 text-sm font-medium text-foreground">
          <QrCode className="size-4 text-muted-foreground" aria-hidden="true" />
          Conectar por QR Code (WhatsApp Web)
        </p>
        <p className="text-sm text-muted-foreground">
          Conecte um número do WhatsApp escaneando um QR Code — sem token e sem painel da Meta. A IA
          atende as mensagens deste número normalmente.
        </p>
        <form action={connectAction}>
          <Button
            type="submit"
            size="sm"
            disabled={!hasSubscription || reachedLimit || isConnecting}
          >
            {isConnecting ? (
              <>
                <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                Conectando…
              </>
            ) : (
              <>
                <QrCode data-icon="inline-start" className="size-3" aria-hidden="true" />
                Conectar via QR Code
              </>
            )}
          </Button>
          {connectState.message ? (
            <p className="mt-2 text-xs text-muted-foreground" role="status">
              {connectState.message}
            </p>
          ) : null}
        </form>
        {reachedLimit ? (
          <p className="text-xs text-muted-foreground">
            Limite de números do seu plano atingido. Remova uma conexão para adicionar outra.
          </p>
        ) : null}
      </div>
    );
  }

  const qrRemaining = qr
    ? Math.max(0, Math.ceil((QR_VISIBLE_MS - (now - Date.parse(qr.generatedAt))) / 1000))
    : 0;
  const qrExpired = qr !== null && qrRemaining === 0;

  return (
    <div className="rounded-xl border border-border/60 bg-background/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium">
          {instance.name ?? (instance.phone ? formatBrPhone(instance.phone) : 'Número')}
          {instance.state === 'CONNECTED' && instance.phone ? (
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {formatBrPhone(instance.phone)}
            </span>
          ) : null}
        </p>
        <div className="flex items-center gap-2">
          {instance.state === 'CONNECTED' ? (
            <Badge className="bg-primary/15 text-primary ring-1 ring-primary/25">
              <CheckCircle2 data-icon="inline-start" className="size-3" aria-hidden="true" />
              Conectada
            </Badge>
          ) : instance.state === 'ERROR' ? (
            <Badge variant="destructive">
              <TriangleAlert data-icon="inline-start" className="size-3" aria-hidden="true" />
              Erro
            </Badge>
          ) : instance.state === 'CONNECTING' ? (
            <Badge variant="secondary">
              <RefreshCw
                data-icon="inline-start"
                className="size-3 animate-spin [animation-duration:2.5s]"
                aria-hidden="true"
              />
              Aguardando scan
            </Badge>
          ) : (
            <Badge variant="secondary">
              <CircleDashed data-icon="inline-start" className="size-3" aria-hidden="true" />
              Desconectada
            </Badge>
          )}
          <DisconnectButton
            disabled={instance.state !== 'CONNECTED'}
            state={disconnectState}
            action={disconnectAction}
            isPending={isDisconnecting}
          />
          <DeleteButton state={deleteState} action={deleteAction} isPending={isDeleting} />
        </div>
      </div>

      {instance.state === 'CONNECTED' ? (
        <p className="mt-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-sm text-muted-foreground">
          A IA responde automaticamente às mensagens recebidas neste número.
        </p>
      ) : null}

      {instance.state === 'ERROR' ? (
        <div className="mt-3 space-y-3">
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {instance.lastError ?? 'Falha na conexão com a Evolution API.'}
          </p>
          <form action={connectAction}>
            <Button type="submit" size="sm" disabled={isConnecting}>
              <RefreshCw data-icon="inline-start" className="size-3" aria-hidden="true" />
              Tentar novamente
            </Button>
          </form>
        </div>
      ) : null}

      {(instance.state === 'CONNECTING' || instance.state === 'DISCONNECTED') &&
      !instance.lastError ? (
        <div className="mt-3 space-y-3">
          {qr && !qrExpired ? (
            <>
              {/* QR é a credencial de pareamento do PRÓPRIO número do
                  tenant — exibido só aqui, para quem pode gerenciar a
                  integração (a rota de polling revalida a sessão). */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={
                  qr.base64.startsWith('data:') ? qr.base64 : `data:image/png;base64,${qr.base64}`
                }
                alt="QR Code de pareamento do WhatsApp"
                className="mx-auto size-56 rounded-lg border border-border/60 bg-white p-2 sm:size-64"
              />
              <p className="text-center text-sm text-muted-foreground" role="status">
                {instance.state === 'CONNECTING'
                  ? 'Abra o WhatsApp → Aparelhos conectados → Conectar um aparelho e escaneie o QR Code acima.'
                  : 'Gere um novo QR Code e escaneie para reconectar o número.'}{' '}
                Este QR expira em {qrRemaining}s.
              </p>
            </>
          ) : (
            <p
              className="rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-sm text-muted-foreground"
              role="status"
            >
              <Loader2
                className="mr-1.5 inline size-3.5 animate-spin align-[-2px]"
                aria-hidden="true"
              />
              {qrExpired ? 'QR Code expirado — gerando um novo…' : 'Gerando QR Code…'}
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isRefreshing}
              onClick={handleRefreshQr}
            >
              <RefreshCw data-icon="inline-start" className="size-3" aria-hidden="true" />
              Gerar novo QR Code
            </Button>
            {refreshMessage ? (
              <p className="text-xs text-muted-foreground" role="status">
                {refreshMessage}
              </p>
            ) : null}
          </div>
          {pollError ? (
            <p className="text-xs text-muted-foreground" role="status">
              Não foi possível atualizar o estado agora — tentando novamente.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Diálogo de confirmação de desconexão (logout do WhatsApp Web). */
function DisconnectButton({
  disabled,
  state,
  action,
  isPending,
}: {
  disabled: boolean;
  state: EvolutionActionState;
  action: (payload: FormData) => void;
  isPending: boolean;
}) {
  const [open, setOpen] = useState(false);

  // Fecha quando a action conclui (padrão "ajustar estado durante o
  // render" de delete-conversation-button.tsx).
  const [prevState, setPrevState] = useState(state);
  if (state !== prevState) {
    setPrevState(state);
    setOpen(false);
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Unplug className="size-3" data-icon="inline-start" aria-hidden="true" />
        Desconectar
      </Button>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          <Dialog.Title className="text-lg font-bold tracking-tight">
            Desconectar número?
          </Dialog.Title>
          <Dialog.Description className="mt-1.5 text-sm text-muted-foreground">
            O WhatsApp Web deste número será desconectado e a IA para de responder por ele. As
            conversas ficam preservadas no painel. Para religar, gere um novo QR Code.
          </Dialog.Description>
          <form action={action} className="mt-5 space-y-3">
            <div className="flex justify-end gap-2">
              <Dialog.Close
                className={cn(
                  buttonVariants({ variant: 'outline' }),
                  'pointer-events-auto disabled:pointer-events-none disabled:opacity-50',
                )}
                disabled={isPending}
              >
                Cancelar
              </Dialog.Close>
              <Button type="submit" variant="destructive" disabled={isPending}>
                {isPending ? (
                  <>
                    <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                    Desconectando…
                  </>
                ) : (
                  'Desconectar'
                )}
              </Button>
            </div>
            {state.message ? (
              <p className="text-right text-xs text-destructive" role="alert">
                {state.message}
              </p>
            ) : null}
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Diálogo de confirmação de remoção da integração. */
function DeleteButton({
  state,
  action,
  isPending,
}: {
  state: EvolutionActionState;
  action: (payload: FormData) => void;
  isPending: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [prevState, setPrevState] = useState(state);
  if (state !== prevState) {
    setPrevState(state);
    setOpen(false);
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        aria-label="Remover integração"
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-4" aria-hidden="true" />
      </Button>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          <Dialog.Title className="text-lg font-bold tracking-tight">
            Remover integração?
          </Dialog.Title>
          <Dialog.Description className="mt-1.5 text-sm text-muted-foreground">
            A instância é apagada do servidor e o número deixa de receber o atendimento da IA. As
            conversas ficam preservadas no painel. Você pode conectar novamente quando quiser.
          </Dialog.Description>
          <form action={action} className="mt-5 space-y-3">
            <div className="flex justify-end gap-2">
              <Dialog.Close
                className={cn(
                  buttonVariants({ variant: 'outline' }),
                  'pointer-events-auto disabled:pointer-events-none disabled:opacity-50',
                )}
                disabled={isPending}
              >
                Cancelar
              </Dialog.Close>
              <Button type="submit" variant="destructive" disabled={isPending}>
                {isPending ? (
                  <>
                    <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                    Removendo…
                  </>
                ) : (
                  'Remover'
                )}
              </Button>
            </div>
            {state.message ? (
              <p className="text-right text-xs text-destructive" role="alert">
                {state.message}
              </p>
            ) : null}
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
