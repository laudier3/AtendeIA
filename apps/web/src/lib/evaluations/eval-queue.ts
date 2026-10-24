// ─── Fila BullMQ de avaliações ─────────────────────────────────────
// jobId = inviteId: re-enfileirar o mesmo convite nunca duplica a
// pergunta. attempts 5 + backoff exponencial 5s; removeOnComplete/Fail
// limitam o crescimento do Redis. Worker-safe: sem server-only/next/*
// (importado pelo bundle do worker e pelas actions do painel).

import { getEnv, QUEUES } from '@smartatende/config';
import { Queue } from 'bullmq';

import { createRedisConnection } from '@/lib/redis';

export interface EvaluationJobData {
  inviteId: string;
}

// Mesmo teto da fila de e-mails: com o Redis fora, o add não trava para
// sempre (maxRetriesPerRequest: null); o convite fica PENDING e a pergunta
// é tentada de novo no próximo inbound (reply-core) ou no retry do evento.
const ENQUEUE_TIMEOUT_MS = 1500;

let evaluationQueue: Queue<EvaluationJobData> | null = null;

function getEvaluationQueue(): Queue<EvaluationJobData> {
  evaluationQueue ??= new Queue<EvaluationJobData>(QUEUES.evaluations, {
    connection: createRedisConnection(getEnv().REDIS_URL),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 2000,
    },
  });
  return evaluationQueue;
}

/**
 * Enfileira o envio da pergunta e devolve false quando o Redis não
 * responde a tempo. O processador é idempotente (só pergunta convite
 * PENDING com sentAt null), então um add que complete depois do timeout é
 * inofensivo.
 */
export async function enqueueEvaluationSend(job: EvaluationJobData): Promise<boolean> {
  try {
    const queue = getEvaluationQueue();
    await Promise.race([
      queue.add('send-evaluation-ask', job, { jobId: job.inviteId }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('tempo limite ao enfileirar')), ENQUEUE_TIMEOUT_MS),
      ),
    ]);
    return true;
  } catch (error) {
    console.warn('[evaluations] fila indisponível:', (error as Error).message);
    return false;
  }
}
