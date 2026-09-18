// ─── Processador da fila `emails` ────────────────────────────────
// Cada job é um EmailLog (jobId = emailLogId). O núcleo do envio vive em
// lib/email/sender.ts — compartilhado com o fallback síncrono do serviço.
// Retry: falha relança para o BullMQ re-tentar (attempts 5 + backoff
// exponencial definidos na fila em lib/email/queue.ts). Na ÚLTIMA
// tentativa o e-mail é marcado FAILED (erro sanitizado) e o job vai para
// a DLQ — inspeção operacional, sem consumer (spec §21). Worker-safe:
// sem server-only/next/* (importado pelo bundle esbuild).

import type { Job, Queue } from 'bullmq';
import type { EmailJobData } from '@/lib/email/queue';
import { markEmailFailed, processEmailLog, sanitizeEmailError } from '@/lib/email/sender';

export interface EmailProcessorDeps {
  /** Fila de dead-letter: recebe o job esgotado, com erro sanitizado. */
  dlq: Queue;
}

export function createEmailProcessor({ dlq }: EmailProcessorDeps) {
  return async function processEmailJob(job: Job<EmailJobData>): Promise<{ id: string }> {
    try {
      return await processEmailLog(job.data);
    } catch (error) {
      // O BullMQ incrementa attemptsMade só no moveToFailed — durante a
      // execução N ele vale N-1, então a atual é a última quando
      // attemptsMade + 1 >= attempts. Nas anteriores, relançar para o
      // BullMQ agendar o retry com backoff.
      const maxAttempts = job.opts.attempts ?? 1;
      if (job.attemptsMade + 1 < maxAttempts) {
        throw error;
      }

      // Última tentativa: encerra o retry com estado persistido — FAILED
      // no EmailLog + job na DLQ (sem consumer; inspeção operacional).
      const errorMessage = sanitizeEmailError(error);
      await markEmailFailed(job.data.emailLogId, errorMessage, job.data.recipientId);
      await dlq.add(
        'email-dead-letter',
        { ...job.data, error: errorMessage, failedAt: new Date().toISOString() },
        { removeOnComplete: 1000, removeOnFail: 2000 },
      );
      console.error(
        `[email-worker] e-mail ${job.data.emailLogId} esgotou ${maxAttempts} tentativa(s) → DLQ (${errorMessage})`,
      );
      return { id: 'dead-letter' };
    }
  };
}
