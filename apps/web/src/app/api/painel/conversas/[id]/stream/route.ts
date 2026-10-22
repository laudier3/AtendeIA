import { prisma } from '@smartatende/database';
import { uuidSchema } from '@smartatende/validation';
import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import {
  createRealtimeSubscriber,
  tenantEventsChannel,
  type ConversationEventPayload,
} from '@/lib/whatsapp/realtime';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Heartbeat em comentário SSE: mantém vivos os proxy_read_timeout de
 * 60s dos dois nginx (container e host) com folga de ~2,4×. */
const HEARTBEAT_MS = 25_000;

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  // Desliga o proxy buffering do nginx nas duas camadas (container e
  // host): sem isso, frames pequenos ficariam presos no buffer e o
  // "tempo real" viraria latência de buffer.
  'X-Accel-Buffering': 'no',
};

/**
 * Terminal em FORMATO SSE: o EventSource não expõe o status HTTP do
 * erro — um 401/404 em JSON viraria retry em loop infinito (~3s).
 * O evento nomeado chega ao client (que fecha o stream) e o `retry:`
 * reduz qualquer nova tentativa a 1/min.
 */
function sseTerminal(event: string, data: string, status: number): Response {
  return new Response(`retry: 60000\nevent: ${event}\ndata: ${data}\n\n`, {
    status,
    headers: SSE_HEADERS,
  });
}

/**
 * Stream SSE dos eventos da conversa aberta. O client refaz o fetch na
 * rota /messages a cada evento (payload é só um ping com o tipo) — o
 * servidor continua dono dos dados e o merge do feed é reusado intacto.
 *
 * Sessão validada ANTES da assinatura (mesma postura da rota messages);
 * 404 cobre IDOR (outro tenant) E conversa deletada. Redis fora → 503
 * rápido (ping com teto de 2s): o EventSource retry não incomoda e o
 * client cai no fallback de polling.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return sseTerminal('expired', 'session', 401);
  }

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Conversa inválida.' }, { status: 400 });
  }

  const conversation = await prisma.conversation.findFirst({
    where: { id, tenantId: user.tenant.id, deletedAt: null },
    select: { id: true },
  });
  if (!conversation) {
    return sseTerminal('gone', 'conversation', 404);
  }

  const subscriber = createRealtimeSubscriber();
  try {
    await Promise.race([
      subscriber.ping(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('tempo limite ao assinar realtime')), 2000),
      ),
    ]);
  } catch {
    subscriber.disconnect();
    return NextResponse.json({ error: 'Tempo real indisponível.' }, { status: 503 });
  }

  const channel = tenantEventsChannel(user.tenant.id);
  const encoder = new TextEncoder();

  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let cleaned = false;

  // Cleanup idempotente: dispara pelo abort do request (client fechou) E
  // pelo cancel() do stream — um dos dois sempre cobre.
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    void subscriber.unsubscribe(channel).catch(() => {});
    subscriber.disconnect();
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Primeiro chunk IMEDIATO: sem ele, o servidor não envia os headers
      // até o 1º heartbeat (25s) — o EventSource ficaria em CONNECTING e
      // mensagens novas da conversa aberta só chegariam no heartbeat.
      try {
        controller.enqueue(encoder.encode(': conectado\n\n'));
      } catch {
        cleanup();
        return;
      }

      subscriber.on('message', (receivedChannel, raw) => {
        if (receivedChannel !== channel) return;
        let event: ConversationEventPayload;
        try {
          event = JSON.parse(raw) as ConversationEventPayload;
        } catch {
          return; // payload inválido: ignora, nunca derruba o stream
        }
        // Eventos do SINO (não lidas) não interessam a esta stream —
        // o refetch de /messages seria inútil; o header os consome.
        if (event.type === 'notification') return;
        // Eventos de OUTRAS conversas do tenant não interessam a esta
        // stream; eventos tenant-wide (statuses ✓✓) passam sempre.
        if (event.conversationId && event.conversationId !== id) return;
        try {
          controller.enqueue(encoder.encode(`data: ${raw}\n\n`));
        } catch {
          cleanup();
        }
      });

      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': ping\n\n'));
        } catch {
          cleanup();
        }
      }, HEARTBEAT_MS);

      subscriber.subscribe(channel).catch((error) => {
        console.warn('[realtime] falha ao assinar canal do tenant:', (error as Error).message);
        cleanup();
        try {
          controller.close();
        } catch {
          // stream já cancelado: nada a fazer
        }
      });
    },
    cancel() {
      cleanup();
    },
  });

  request.signal.addEventListener('abort', cleanup);

  return new Response(stream, { headers: SSE_HEADERS });
}
