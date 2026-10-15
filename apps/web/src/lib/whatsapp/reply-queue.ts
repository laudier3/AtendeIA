// ─── Fila BullMQ de respostas do WhatsApp (Fase 4) ───────────────
// jobId = id da mensagem na Meta/Evolution: replay/corrida da mesma
// mensagem nunca duplica o job. attempts 5 + backoff exponencial 5s;
// removeOnComplete/Fail limitam o crescimento do Redis. Sem
// server-only/next/*: este módulo é importado pelo bundle do worker E
// pelo fallback síncrono da rota do webhook (padrão de `lib/email/queue.ts`).
//
// O canal do envio é UM dos dois (provider adapter do reply-core): job da
// Meta carrega connectionId, job do Evolution carrega evolutionInstanceId
// — o pipeline compartilhado (gates de estado, IA, handoff, opt-out,
// comandos) é o MESMO para ambos.

import { getEnv, QUEUES } from '@smartatende/config';
import { Queue } from 'bullmq';
import { createRedisConnection } from '@/lib/redis';

export type WhatsAppReplyJobData = {
  conversationId: string;
  inboundMessageId: string;
} & (
  | { connectionId: string; evolutionInstanceId?: never }
  | { connectionId?: never; evolutionInstanceId: string }
);

// BullMQ 5.81: `blockingConnection: false` não cobre Queue.add — com o
// Redis fora, o add esperaria para sempre (maxRetriesPerRequest: null).
// Este teto permite o fallback síncrono da rota do webhook.
const ENQUEUE_TIMEOUT_MS = 1500;

let whatsAppReplyQueue: Queue<WhatsAppReplyJobData> | null = null;

function getWhatsAppReplyQueue(): Queue<WhatsAppReplyJobData> {
  whatsAppReplyQueue ??= new Queue<WhatsAppReplyJobData>(QUEUES.whatsappReplies, {
    connection: createRedisConnection(getEnv().REDIS_URL),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 2000,
    },
  });
  return whatsAppReplyQueue;
}

/**
 * Enfileira a resposta da IA e devolve false quando o Redis não responde
 * a tempo (o caller faz o fallback síncrono fire-and-forget). Um add que
 * complete DEPOIS do timeout é inofensivo: o worker usa `hasOutboundAfter`
 * para não enviar duas vezes a mesma conversa.
 */
export async function enqueueWhatsAppReply(job: WhatsAppReplyJobData): Promise<boolean> {
  try {
    const queue = getWhatsAppReplyQueue();
    await Promise.race([
      queue.add('send-whatsapp-reply', job, { jobId: job.inboundMessageId }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('tempo limite ao enfileirar')), ENQUEUE_TIMEOUT_MS),
      ),
    ]);
    return true;
  } catch (error) {
    console.warn('[whatsapp] fila indisponível:', (error as Error).message);
    return false;
  }
}
