// ─── Eventos em tempo real do painel (SSE + Redis pub/sub) ──────────
// As mutações (webhook Meta no `web`, respostas da IA no `worker` —
// containers separados) publicam um "ping" no canal do tenant; a rota
// SSE /api/painel/conversas/[id]/stream assina o canal e o client
// refaz o fetch na rota /messages (payload minúsculo, sem duplicar
// serialização/merge). Sem next/* nem server-only: este módulo é
// importado pelo bundle do worker E pela rota do webhook (padrão de
// `reply-queue.ts`).

import { getEnv } from '@smartatende/config';
import { Redis } from 'ioredis';

/** Prefixo do canal de eventos por tenant (um assinante por conversa aberta). */
export const REALTIME_TENANT_PREFIX = 'realtime:tenant:';

export function tenantEventsChannel(tenantId: string): string {
  return `${REALTIME_TENANT_PREFIX}${tenantId}`;
}

/** Evento que trafega no canal. `conversationId` ausente = tenant-wide
 * (statuses ✓✓ e o sino de notificações — qualquer alteração relevante
 * do estado de não lidas, que atualiza o painel inteiro do tenant). */
export interface ConversationEventPayload {
  type: 'message' | 'status' | 'notification';
  conversationId?: string;
}

export type ConversationEventInput = {
  tenantId: string;
  conversationId?: string;
  type: 'message' | 'status' | 'notification';
};

let publisher: Redis | null = null;
const warnedErrors = new Set<string>();

/** Log uma vez por mensagem de erro — queda prolongada do Redis não vira spam. */
function warnOnce(message: string): void {
  if (warnedErrors.has(message)) return;
  warnedErrors.add(message);
  console.warn(message);
}

// Publisher fail-fast: `enableOfflineQueue: false` faz o publish rejeitar
// na hora quando o Redis está fora (o default enfileiraria por até 20
// tentativas × 2s e atrasaria o webhook). O retryStrategy default segue
// reconectando em background — quando o Redis volta, o publish volta a
// funcionar. `maxRetriesPerRequest: 1` é cinto extra.
function getPublisher(): Redis {
  if (!publisher) {
    publisher = new Redis(getEnv().REDIS_URL, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    // Sem listener, queda do Redis vira unhandled 'error' → crash do processo.
    publisher.on('error', (error) => {
      warnOnce(`[realtime] publisher redis: ${error.message}`);
    });
  }
  return publisher;
}

/**
 * Publica um evento no canal do tenant. Nunca lança: sem Redis, o painel
 * cai no fallback de polling do client — o webhook/worker não pode ser
 * derrubado pelo mecanismo de aviso.
 */
export async function publishConversationEvent(input: ConversationEventInput): Promise<void> {
  const payload: ConversationEventPayload = { type: input.type };
  if (input.conversationId) payload.conversationId = input.conversationId;
  try {
    await getPublisher().publish(tenantEventsChannel(input.tenantId), JSON.stringify(payload));
  } catch (error) {
    warnOnce(`[realtime] falha ao publicar evento: ${(error as Error).message}`);
  }
}

/**
 * Assinante dedicado do stream SSE. Defaults de propósito: offline queue
 * (comandos aguardam a conexão) e autoResubscribe (re-subinscreve sozinho
 * quando o Redis volta). `connectTimeout` curto para o 503 ser rápido.
 */
export function createRealtimeSubscriber(): Redis {
  const subscriber = new Redis(getEnv().REDIS_URL, {
    connectTimeout: 2000,
  });
  subscriber.on('error', (error) => {
    warnOnce(`[realtime] subscriber redis: ${error.message}`);
  });
  return subscriber;
}

/** Limpa o publisher singleton (testes de integração e graceful shutdown). */
export function closeRealtimePublisher(): void {
  if (publisher) {
    publisher.disconnect();
    publisher = null;
  }
}
