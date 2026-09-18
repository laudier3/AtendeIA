/**
 * Teste de integração do pipeline de filas contra Redis REAL (compose).
 *
 * Publica um job na fila `health-ping` e espera o worker processar —
 * provado pelo valor de `worker:last-ping` no Redis. A asserção é feita
 * na CHAVE, não no evento de um worker específico: se o worker de dev
 * estiver rodando junto, ele pode consumir o job (comportamento real de
 * fila concorrente) e o teste continua válido.
 */
import { QUEUES, WORKER_HEALTH_KEY } from '@smartatende/config';
import { Queue, Worker } from 'bullmq';
import { afterAll, describe, expect, it } from 'vitest';
import { loadEnvFile, parseEnv } from '@smartatende/config';
import { createRedisConnection } from '../lib/redis';
import { createHealthPingProcessor } from './health-ping';

loadEnvFile();
const env = parseEnv();

const connection = createRedisConnection(env.REDIS_URL);
const queue = new Queue(QUEUES.healthPing, { connection });
const worker = new Worker(QUEUES.healthPing, createHealthPingProcessor(connection), {
  connection,
  concurrency: 1,
});

worker.on('failed', (job, err) => {
  console.error(`[teste] job ${job?.id ?? '?'} falhou:`, err);
});

describe('pipeline BullMQ health-ping (Redis real)', () => {
  it('job publicado é processado e grava worker:last-ping', async () => {
    const before = await connection.get(WORKER_HEALTH_KEY);
    const job = await queue.add('ping', { at: new Date().toISOString() });
    expect(job.id).toBeTruthy();

    // Espera a chave mudar (worker processou) — timeout de 12s.
    const deadline = Date.now() + 12_000;
    let current = before;
    while (current === before && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      current = await connection.get(WORKER_HEALTH_KEY);
    }

    expect(current).not.toBe(before);
    expect(current).toBeTruthy();
    const processedAt = Date.parse(current as string);
    expect(processedAt).toBeGreaterThan(Date.now() - 60_000);
    expect(processedAt).toBeLessThanOrEqual(Date.now() + 1_000);
  }, 20_000);
});

afterAll(async () => {
  await worker.close();
  await queue.close();
  connection.quit();
});
