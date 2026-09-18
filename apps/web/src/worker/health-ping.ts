import { WORKER_HEALTH_KEY } from '@smartatende/config';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';

/**
 * Processador da fila `health-ping`: grava o instante do processamento no
 * Redis. É a prova real do pipeline de filas (queue → worker → Redis) —
 * verificável com `redis-cli GET worker:last-ping`.
 */
export function createHealthPingProcessor(redis: Redis) {
  return async function processHealthPing(_job: Job): Promise<string> {
    const processedAt = new Date().toISOString();
    await redis.set(WORKER_HEALTH_KEY, processedAt);
    return processedAt;
  };
}
