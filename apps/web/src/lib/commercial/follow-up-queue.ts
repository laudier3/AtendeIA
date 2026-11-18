// ─── Fila BullMQ de follow-ups (Inteligência Comercial) ────────────
// jobId = id do follow-up: corrida entre enfileirar na aprovação e o
// sweep nunca duplica o job. O sweep re-enfileira APPROVED sem job vivo
// (remoção de stale primeiro — lição do buraco negro do BullMQ nas
// campanhas). Sem server-only/next/*: bundle do worker + server actions.

import { getEnv, QUEUES } from '@smartatende/config';
import { Queue } from 'bullmq';
import { createRedisConnection } from '@/lib/redis';

export interface FollowUpJobData {
  followUpId: string;
}

const ENQUEUE_TIMEOUT_MS = 1500;

let followUpQueue: Queue<FollowUpJobData> | null = null;

function getFollowUpQueue(): Queue<FollowUpJobData> {
  followUpQueue ??= new Queue<FollowUpJobData>(QUEUES.followUps, {
    connection: createRedisConnection(getEnv().REDIS_URL),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 2000,
    },
  });
  return followUpQueue;
}

async function addFollowUpJob(followUpId: string): Promise<boolean> {
  try {
    await Promise.race([
      getFollowUpQueue().add('send-follow-up', { followUpId }, { jobId: followUpId }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('tempo limite ao enfileirar')), ENQUEUE_TIMEOUT_MS),
      ),
    ]);
    return true;
  } catch (error) {
    console.warn('[commercial] fila de follow-ups indisponível:', (error as Error).message);
    return false;
  }
}

/** Enfileira para JÁ (aprovação) — false = Redis fora (o sweep cobre). */
export function enqueueFollowUpNow(followUpId: string): Promise<boolean> {
  return addFollowUpJob(followUpId);
}

/** Remove o job se CONCLUÍDO/FALHO (dedupe black hole) — job vivo fica. */
export async function removeStaleFollowUpJob(followUpId: string): Promise<void> {
  try {
    const state = await getFollowUpQueue().getJobState(followUpId);
    if (state === 'completed' || state === 'failed') {
      await getFollowUpQueue().remove(followUpId);
    }
  } catch (error) {
    console.warn(
      '[commercial] verificação do job de follow-up indisponível:',
      (error as Error).message,
    );
  }
}
