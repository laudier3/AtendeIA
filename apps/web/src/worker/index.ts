import { loadEnvFile, parseEnv, QUEUES } from '@smartatende/config';
import { Queue, Worker } from 'bullmq';
import { createRedisConnection } from '../lib/redis';
import { createCampaignProcessor } from './campaign-processor';
import { createCampaignSweepProcessor } from './campaign-sweep-processor';
import { createEmailProcessor } from './email-processor';
import { createEvaluationProcessor } from './evaluation-processor';
import { createHealthPingProcessor } from './health-ping';
import { createPreChartProcessor, notifyPreChartFailure } from './prechart-processor';
import { createWhatsAppReplyProcessor } from './whatsapp-processor';

/**
 * Worker do smartatende:
 * - fila `health-ping` (Fase 1): job recorrente que grava `worker:last-ping`
 *   no Redis — prova de vida do pipeline de filas;
 * - fila `emails` (Fase 8): envio via Resend com retry/backoff e
 *   dead-letter na `emails-dlq` na última tentativa (spec §21);
 * - fila `whatsapp-replies` (Fase 4): resposta automática da IA via
 *   WhatsApp Cloud API com retry/backoff (sem DLQ — ver
 *   whatsapp-processor.ts);
 * - fila `whatsapp-campaigns` (Fase 9): envio de campanhas agendadas
 *   (concurrency 1 — pacing por job) com checkpoint de PENDING;
 * - fila `whatsapp-campaign-sweep` (Fase 9): job recorrente de 60s que
 *   re-enfileira SCHEDULED vencidas sem job (rede de segurança);
 * - fila `evaluations` (Fase 13): pergunta de avaliação 1–5 ao cliente
 *   (BOOKING/SERVICE) respeitando a janela de 24h da Meta;
 * - fila `precharts` (out/2026): criação idempotente do pré-prontuário do
 *   agendamento confirmado da IA (retry/backoff; falha de negócio vira
 *   skip, falha de infraestrutura notifica o sino PRECHART_ERROR).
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

const campaignQueue = new Queue(QUEUES.whatsappCampaigns, { connection });
const campaignWorker = new Worker(QUEUES.whatsappCampaigns, createCampaignProcessor(), {
  connection,
  concurrency: 1,
});

campaignWorker.on('completed', (job, result) => {
  console.log(
    `[campaign-worker] campanha ${job.data.campaignId} → ${result.status} (${result.sent} enviadas, ${result.failed} com falha)`,
  );
});

campaignWorker.on('failed', (job, err) => {
  console.error(
    `[campaign-worker] campanha ${job?.data.campaignId ?? '?'} falhou (tentativa ${job?.attemptsMade ?? '?'}):`,
    err,
  );
});

const campaignSweepQueue = new Queue(QUEUES.whatsappCampaignSweep, { connection });
const campaignSweepWorker = new Worker(
  QUEUES.whatsappCampaignSweep,
  createCampaignSweepProcessor(),
  {
    connection,
    concurrency: 1,
  },
);

campaignSweepWorker.on('completed', (job, result) => {
  console.log(
    `[campaign-sweep] varredura #${job.id ?? '?'} → ${result.enqueued} campanha(s) enfileirada(s)`,
  );
});

campaignSweepWorker.on('failed', (job, err) => {
  console.error(`[campaign-sweep] varredura #${job?.id ?? '?'} falhou:`, err);
});

const evaluationQueue = new Queue(QUEUES.evaluations, { connection });
const evaluationWorker = new Worker(QUEUES.evaluations, createEvaluationProcessor(), {
  connection,
  concurrency: 5,
});

evaluationWorker.on('completed', (job, result) => {
  console.log(
    `[evaluation-worker] convite ${job.data.inviteId} → ${result.id ?? `skip:${result.skipped}`}`,
  );
});

evaluationWorker.on('failed', (job, err) => {
  console.error(
    `[evaluation-worker] convite ${job?.data.inviteId ?? '?'} falhou (tentativa ${job?.attemptsMade ?? '?'}):`,
    err,
  );
});

const preChartQueue = new Queue(QUEUES.precharts, { connection });
const preChartWorker = new Worker(QUEUES.precharts, createPreChartProcessor(), {
  connection,
  concurrency: 2,
});

preChartWorker.on('completed', (job, result) => {
  const { preChartId, skipped } = result as { preChartId?: string; skipped?: string };
  console.log(
    skipped
      ? `[prechart-worker] ${job.data.appointmentId} → skip (${skipped})`
      : `[prechart-worker] ${job.data.appointmentId} → ${preChartId ?? '?'}`,
  );
});

// `failed` = tentativas esgotadas: notifica o sino do painel (deduplicado).
preChartWorker.on('failed', (job, err) => {
  console.error(
    `[prechart-worker] pré-prontuário ${job?.data.appointmentId ?? '?'} falhou (tentativa ${job?.attemptsMade ?? '?'}):`,
    err,
  );
  if (job) void notifyPreChartFailure(job);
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
  await campaignSweepQueue.add(
    'sweep',
    {},
    {
      jobId: 'campaign-sweep-recurring',
      repeat: { every: 60_000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  );
  console.log(`[worker] fila "${QUEUES.healthPing}" ativa — ping recorrente a cada 15s`);
  console.log(`[worker] fila "${QUEUES.emails}" ativa — envio com retry/backoff e DLQ`);
  console.log(`[worker] fila "${QUEUES.whatsappReplies}" ativa — respostas automáticas da IA`);
  console.log(
    `[worker] fila "${QUEUES.whatsappCampaigns}" ativa — campanhas agendadas (pacing por job)`,
  );
  console.log(
    `[worker] fila "${QUEUES.whatsappCampaignSweep}" ativa — sweep de agendadas a cada 60s`,
  );
  console.log(`[worker] fila "${QUEUES.evaluations}" ativa — perguntas de avaliação (1–5)`);
  console.log(`[worker] fila "${QUEUES.precharts}" ativa — pré-prontuários de agendamentos da IA`);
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
    await campaignWorker.close();
    await campaignSweepWorker.close();
    await evaluationWorker.close();
    await preChartWorker.close();
    await emailQueue.close();
    await emailDlq.close();
    await healthQueue.close();
    await whatsAppReplyQueue.close();
    await campaignQueue.close();
    await campaignSweepQueue.close();
    await evaluationQueue.close();
    await preChartQueue.close();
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
