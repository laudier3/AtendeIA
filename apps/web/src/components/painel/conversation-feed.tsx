'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import { markConversationReadAction } from '@/app/actions/conversations';
import { MessageBubble, type MessageBubbleData } from '@/components/painel/message-bubble';

/** Intervalo do polling de SEGURANÇA (ms). O fluxo normal é o stream SSE
 * (evento → refetch imediato); este intervalo roda sempre e cobre queda
 * do Redis/stream silenciosa — e é quem detecta 401/404 como sempre. */
const FALLBACK_POLL_MS = 30_000;

/** Mensagem no fio JSON: datas chegam como ISO string. */
type MessageJson = Omit<
  MessageBubbleData,
  'createdAt' | 'editedAt' | 'deletedAt' | 'deliveredAt' | 'readAt'
> & {
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
};

function toMessage(item: MessageJson): MessageBubbleData {
  return {
    ...item,
    createdAt: new Date(item.createdAt),
    editedAt: item.editedAt ? new Date(item.editedAt) : null,
    deletedAt: item.deletedAt ? new Date(item.deletedAt) : null,
    deliveredAt: item.deliveredAt ? new Date(item.deliveredAt) : null,
    readAt: item.readAt ? new Date(item.readAt) : null,
  };
}

/** Junta a resposta do polling no estado local. */
function mergeMessages(
  current: MessageBubbleData[],
  incoming: MessageBubbleData[],
): MessageBubbleData[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const item of incoming) {
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
      continue;
    }
    // Campos donos do servidor são substituídos (só progridem lá);
    // corpo/createdAt não mudam — edição chega via router.refresh().
    byId.set(item.id, {
      ...existing,
      deliveryStatus: item.deliveryStatus,
      deliveredAt: item.deliveredAt,
      readAt: item.readAt,
      editedAt: item.editedAt,
      deletedAt: item.deletedAt,
    });
  }
  return [...byId.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

type ConversationFeedProps = {
  conversationId: string;
  initialMessages: MessageBubbleData[];
};

/**
 * Feed ao vivo da conversa aberta (Fase 5 + tempo real): estado local
 * mergeado por stream SSE (`/api/painel/conversas/[id]/stream` — cada
 * evento dispara um refetch na rota force-dynamic, o payload é só um
 * ping) com polling de 30s como rede de segurança. O servidor continua
 * dono dos dados — o merge só SUBSTITUI campos progressivos (status de
 * entrega/leitura, edição, soft delete) e adiciona mensagens novas;
 * corpo e data de criação nunca mudam no client.
 *
 * Abrir a conversa marca como lida (sino zera): action de efeito no
 * mount + router.refresh() UMA vez — revalidatePath não afeta o fetch
 * do client, o refresh traz o RSC novo (badge do sino incluído).
 * Sessão expirada e conversa apagada chegam por DOIS caminhos (stream
 * com eventos terminais `expired`/`gone` — o EventSource não expõe o
 * status HTTP — ou o 401/404 do poll): para tudo e volta para a lista.
 */
export function ConversationFeed({ conversationId, initialMessages }: ConversationFeedProps) {
  const router = useRouter();

  const [messages, setMessages] = useState<MessageBubbleData[]>(initialMessages);
  // RSC revalidado (mark-read, edição, delete) chega por props novas:
  // re-sincroniza o estado SEM perder o que o polling já trouxe — o
  // padrão "ajustar estado quando props mudam" (header.tsx) é idêntico.
  const [previousInitial, setPreviousInitial] = useState(initialMessages);
  if (previousInitial !== initialMessages) {
    setPreviousInitial(initialMessages);
    setMessages(initialMessages);
  }

  // Abrir = ler. Falha é silenciosa de propósito (sino sem erro).
  useEffect(() => {
    let cancelled = false;
    void markConversationReadAction(conversationId).then((result) => {
      if (!cancelled && result.ok) router.refresh();
    });
    return () => {
      cancelled = true;
    };
  }, [conversationId, router]);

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
      // Nunca sobrepor ciclos; aba oculta não gasta requisições.
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const response = await fetch(`/api/painel/conversas/${conversationId}/messages`, {
          cache: 'no-store',
        });
        if (stopped) return;
        if (response.status === 401) {
          stopped = true; // sessão expirada: nunca mais pollar
          stop();
          return;
        }
        if (response.status === 404) {
          stopped = true; // conversa apagada (ou de outro tenant)
          stop();
          router.replace('/painel/conversas');
          return;
        }
        if (!response.ok) throw new Error(`poll → ${response.status}`);
        const data = (await response.json()) as { messages: MessageJson[] };
        if (stopped) return;
        setMessages((current) => mergeMessages(current, data.messages.map(toMessage)));
      } catch {
        // Rede fora ou 5xx: silencioso — o próximo ciclo tenta de novo.
      } finally {
        inFlight = false;
      }
    };

    // Aba oculta: o stream continua conectado (custo baixo); ao voltar,
    // refetch imediato em vez de esperar o ciclo de segurança de 30s.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };

    void poll();
    timer = setInterval(() => void poll(), FALLBACK_POLL_MS);
    document.addEventListener('visibilitychange', onVisible);

    // Stream SSE: cada evento (mensagem nova/status ✓✓) vira refetch na
    // hora. EventSource re-conecta sozinho; `expired`/`gone` são eventos
    // terminais do servidor — fecham o stream com a mesma semântica dos
    // 401/404 do poll acima.
    stream = new EventSource(`/api/painel/conversas/${conversationId}/stream`);
    stream.onmessage = () => void poll();
    stream.addEventListener('expired', () => {
      stopped = true; // sessão expirada: nunca mais pollar
      stop();
    });
    stream.addEventListener('gone', () => {
      stopped = true; // conversa apagada (ou de outro tenant)
      stop();
      router.replace('/painel/conversas');
    });

    return () => {
      stopped = true;
      stop();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [conversationId, router]);

  if (messages.length === 0) {
    return <p className="py-10 text-center text-sm text-muted-foreground">Sem mensagens ainda.</p>;
  }

  return (
    <div className="flex flex-col gap-3" role="log" aria-live="polite">
      {messages.map((message) => (
        <MessageBubble key={message.id} message={message} />
      ))}
    </div>
  );
}
