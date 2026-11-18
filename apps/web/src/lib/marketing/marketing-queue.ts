// ─── Fila BullMQ do Marketing Autônomo ─────────────────────────────
// jobId determinístico por tenant/dia: o sweep recorrente enfileira o
// planejador diário de cada tenant elegível (idempotente). Remoção de job
// stale antes de re-enfileirar — lição do buraco negro do BullMQ.

import { getEnv, QUEUES } from '@smartatende/config';
import { Queue } from 'bullmq';
import { createRedisConnection } from '@/lib/redis';

export interface MarketingPlanJobData {
  tenantId: string;
  date: string;
}

const ENQUEUE_TIMEOUT_MS = 1500;

let marketingQueue: Queue<MarketingPlanJobData> | null = null;

export function getMarketingQueue(): Queue<MarketingPlanJobData> {
  marketingQueue ??= new Queue<MarketingPlanJobData>(QUEUES.marketing, {
    connection: createRedisConnection(getEnv().REDIS_URL),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: 200,
      removeOnFail: 200,
    },
  });
  return marketingQueue;
}

export async function enqueueMarketingPlanJob(tenantId: string, date: string): Promise<boolean> {
  try {
    await Promise.race([
      getMarketingQueue().add(
        'plan-tenant',
        { tenantId, date },
        { jobId: `marketing:plan:${tenantId}:${date}` },
      ),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('tempo limite ao enfileirar')), ENQUEUE_TIMEOUT_MS),
      ),
    ]);
    return true;
  } catch (error) {
    console.warn('[marketing] fila indisponível:', (error as Error).message);
    return false;
  }
}

/** Remove job CONCLUÍDO/FALHO (dedupe black hole) — job vivo fica. */
export async function removeStaleMarketingJob(jobId: string): Promise<void> {
  try {
    const state = await getMarketingQueue().getJobState(jobId);
    if (state === 'completed' || state === 'failed') {
      await getMarketingQueue().remove(jobId);
    }
  } catch (error) {
    console.warn('[marketing] verificação do job indisponível:', (error as Error).message);
  }
}
