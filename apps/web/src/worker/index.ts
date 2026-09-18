import { loadEnvFile, parseEnv, QUEUES } from '@smartatende/config';
import { Queue, Worker } from 'bullmq';
import { createRedisConnection } from '../lib/redis';
import { createEmailProcessor } from './email-processor';
import { createHealthPingProcessor } from './health-ping';
import { createWhatsAppReplyProcessor } from './whatsapp-processor';

/**
 * Worker do smartatende:
 * - fila `health-ping` (Fase 1): job recorrente que grava `worker:last-ping`
 *   no Redis — prova de vida do pipeline de filas;
 * - fila `emails` (Fase 8): envio via Resend com retry/backoff e
 *   dead-letter na `emails-dlq` na última tentativa (spec §21);
 * - fila `whatsapp-replies` (Fase 4): resposta automática da IA via
 *   WhatsApp Cloud API com retry/backoff (sem DLQ — ver
 *   whatsapp-processor.ts).
 *
 * BullMQ 5.81.0 (pinned): no v6 `repeat` virou Job Scheduler — não
 * atualizar sem migrar a API.
 */

loadEnvFile();
const env = parseEnv();

const connection = createRedisConnection(env.REDIS_URL);

const healthQueue = new Queue(QUEUES.healthPing, { connection });
const healthWorker = new Worker(QUEUES.healthPing, createHealthPingProcessor(connection), {
  connection,
  concurrency: 1,
});

healthWorker.on('completed', (job, result) => {
  console.log(`[worker] job ${job.id ?? ''} concluído → ${String(result)}`);
});

// Handler de falha SEMPRE anexado: job falho sem handler derruba o worker.
healthWorker.on('failed', (job, err) => {
  console.error(`[worker] job ${job?.id ?? '?'} falhou:`, err);
});

const emailQueue = new Queue(QUEUES.emails, { connection });
const emailDlq = new Queue(QUEUES.emailsDlq, { connection });
const emailWorker = new Worker(QUEUES.emails, createEmailProcessor({ dlq: emailDlq }), {
  connection,
  concurrency: 5,
});

emailWorker.on('completed', (job, result) => {
  console.log(`[email-worker] e-mail ${job.data.emailLogId} → ${result.id}`);
});

emailWorker.on('failed', (job, err) => {
  console.error(
    `[email-worker] e-mail ${job?.data.emailLogId ?? '?'} falhou (tentativa ${job?.attemptsMade ?? '?'}):`,
    err,
  );
});

const whatsAppReplyQueue = new Queue(QUEUES.whatsappReplies, { connection });
const whatsAppReplyWorker = new Worker(QUEUES.whatsappReplies, createWhatsAppReplyProcessor(), {
  connection,
  concurrency: 5,
});

whatsAppReplyWorker.on('completed', (job, result) => {
  console.log(`[whatsapp-worker] resposta ${job.data.inboundMessageId} → ${result.id}`);
});

whatsAppReplyWorker.on('failed', (job, err) => {
  console.error(
    `[whatsapp-worker] resposta ${job?.data.inboundMessageId ?? '?'} falhou (tentativa ${job?.attemptsMade ?? '?'}):`,
    err,
  );
});

async function start(): Promise<void> {
  // Registro idempotente: mesmo jobId + repeat não duplica entre restarts.
  await healthQueue.add(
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
  console.log(`[worker] fila "${QUEUES.emails}" ativa — envio com retry/backoff e DLQ`);
  console.log(`[worker] fila "${QUEUES.whatsappReplies}" ativa — respostas automáticas da IA`);
}

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker] ${signal} recebido, encerrando…`);
  void (async () => {
    await emailWorker.close();
    await healthWorker.close();
    await whatsAppReplyWorker.close();
    await emailQueue.close();
    await emailDlq.close();
    await healthQueue.close();
    await whatsAppReplyQueue.close();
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
