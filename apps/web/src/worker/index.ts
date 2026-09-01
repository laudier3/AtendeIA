import { loadEnvFile, parseEnv, QUEUES } from '@atendeia/config';
import { Queue, Worker } from 'bullmq';
import { createRedisConnection } from '../lib/redis';
import { createHealthPingProcessor } from './health-ping';

/**
 * Worker do AtendeIA (Fase 1): consome a fila `health-ping` com um job
 * recorrente que grava `worker:last-ping` no Redis.
 *
 * BullMQ 5.81.0 (pinned): no v6 `repeat` virou Job Scheduler — não
 * atualizar sem migrar a API.
 */

loadEnvFile();
const env = parseEnv();

const connection = createRedisConnection(env.REDIS_URL);
const queue = new Queue(QUEUES.healthPing, { connection });
const worker = new Worker(QUEUES.healthPing, createHealthPingProcessor(connection), {
  connection,
  concurrency: 1,
});

worker.on('completed', (job, result) => {
  console.log(`[worker] job ${job.id ?? ''} concluído → ${String(result)}`);
});

// Handler de falha SEMPRE anexado: job falho sem handler derruba o worker.
worker.on('failed', (job, err) => {
  console.error(`[worker] job ${job?.id ?? '?'} falhou:`, err);
});

async function start(): Promise<void> {
  // Registro idempotente: mesmo jobId + repeat não duplica entre restarts.
  await queue.add(
    'ping',
    { at: new Date().toISOString() },
    {
      jobId: 'health-ping-recurring',
      repeat: { every: 15_000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  );
  console.log(`[worker] fila "${QUEUES.healthPing}" ativa — ping recorrente a cada 15s`);
}

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker] ${signal} recebido, encerrando…`);
  void (async () => {
    await worker.close();
    await queue.close();
    connection.quit();
    process.exit(0);
  })();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

start().catch((err: unknown) => {
  console.error('[worker] falha ao iniciar:', err);
  process.exit(1);
});
