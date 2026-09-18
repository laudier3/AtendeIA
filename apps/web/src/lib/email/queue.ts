// ─── Fila BullMQ de e-mails ─────────────────────────────────────
// jobId = emailLogId: re-enfileirar o mesmo e-mail nunca duplica.
// attempts 5 + backoff exponencial 5s (spec §21); removeOnComplete/Fail
// limitam o crescimento do Redis. Sem server-only/next/*: este módulo é
// importado pelo bundle do worker E pelo fallback síncrono do EmailService.

import { getEnv, QUEUES } from '@smartatende/config';
import { Queue } from 'bullmq';
import type { EmailTemplateKey } from '@/lib/email/templates';
import { createRedisConnection } from '@/lib/redis';

export interface EmailJobData {
  emailLogId: string;
  to: string;
  subject: string;
  html: string;
  template: EmailTemplateKey;
  tenantId?: string;
  userId?: string;
  recipientId?: string; // CampaignRecipient.id (e-mails de campanha)
}

// BullMQ 5.81: `blockingConnection: false` não cobre Queue.add — com o
// Redis fora, o add esperaria para sempre (maxRetriesPerRequest: null).
// Este teto permite o fallback síncrono do serviço.
const ENQUEUE_TIMEOUT_MS = 1500;

let emailQueue: Queue<EmailJobData> | null = null;

function getEmailQueue(): Queue<EmailJobData> {
  emailQueue ??= new Queue<EmailJobData>(QUEUES.emails, {
    connection: createRedisConnection(getEnv().REDIS_URL),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 2000,
    },
  });
  return emailQueue;
}

/**
 * Enfileira o envio e devolve false quando o Redis não responde a tempo
 * (o caller faz o fallback síncrono). Um add que complete DEPOIS do
 * timeout é inofensivo: o sender ignora jobs cujo EmailLog não está mais
 * PENDING (idempotência contra envio duplicado).
 */
export async function enqueueEmail(job: EmailJobData): Promise<boolean> {
  try {
    const queue = getEmailQueue();
    await Promise.race([
      queue.add('send-email', job, { jobId: job.emailLogId }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('tempo limite ao enfileirar')), ENQUEUE_TIMEOUT_MS),
      ),
    ]);
    return true;
  } catch (error) {
    console.warn('[email] fila indisponível:', (error as Error).message);
    return false;
  }
}
