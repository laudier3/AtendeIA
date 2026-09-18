// ─── Processador da fila `whatsapp-replies` ──────────────────────
// Cada job é uma mensagem inbound da Meta (jobId = id da mensagem). O
// núcleo vive em lib/whatsapp/reply-core.ts — compartilhado com o
// fallback síncrono da rota do webhook. Retry: falha relança para o
// BullMQ re-tentar (attempts 5 + backoff exponencial definidos em
// lib/whatsapp/reply-queue.ts). Na ÚLTIMA tentativa, loga o erro
// sanitizado e encerra o job — sem DLQ: mensagem de WhatsApp não é
// reprocessável (o envio que falhou pode ser refeito manualmente pelo
// humano no painel quando o composer chegar). Worker-safe: sem
// server-only/next/* (importado pelo bundle esbuild).

import type { Job } from 'bullmq';

import type { WhatsAppReplyJobData } from '@/lib/whatsapp/reply-queue';
import { processWhatsAppReply } from '@/lib/whatsapp/reply-core';

export function createWhatsAppReplyProcessor() {
  return async function processWhatsAppReplyJob(
    job: Job<WhatsAppReplyJobData>,
  ): Promise<{ id: string }> {
    try {
      return await processWhatsAppReply(job);
    } catch (error) {
      // O BullMQ incrementa attemptsMade só no moveToFailed — durante a
      // execução N ele vale N-1, então a atual é a última quando
      // attemptsMade + 1 >= attempts. Nas anteriores, relançar para o
      // BullMQ agendar o retry com backoff.
      const maxAttempts = job.opts.attempts ?? 1;
      if (job.attemptsMade + 1 < maxAttempts) {
        throw error;
      }

      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(
        `[whatsapp-worker] resposta para ${job.data.inboundMessageId} esgotou ${maxAttempts} tentativa(s) (${errorMessage})`,
      );
      return { id: 'failed' };
    }
  };
}
