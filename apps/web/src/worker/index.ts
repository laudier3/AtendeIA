import { loadEnvFile, parseEnv, QUEUES } from '@smartatende/config';
import { Queue, Worker } from 'bullmq';
import { createRedisConnection } from '../lib/redis';
import { createCampaignProcessor } from './campaign-processor';
import { createCampaignSweepProcessor } from './campaign-sweep-processor';
import { createCommercialProcessor } from './commercial-processor';
import { createCommercialSweepProcessor } from './commercial-sweep-processor';
import { createEmailProcessor } from './email-processor';
import { createEvaluationProcessor } from './evaluation-processor';
import { createFollowUpProcessor, failFollowUpJob } from './follow-up-processor';
import { createHealthPingProcessor } from './health-ping';
import { createMarketingProcessor } from './marketing-processor';
import { createMarketingSweepProcessor } from './marketing-sweep-processor';
import { createPreChartProcessor, notifyPreChartFailure } from './prechart-processor';
import { createReminderProcessor } from './reminder-processor';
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

const reminderQueue = new Queue(QUEUES.appointmentReminders, { connection });
const reminderWorker = new Worker(QUEUES.appointmentReminders, createReminderProcessor(), {
  connection,
  concurrency: 1,
});

reminderWorker.on('completed', (job, result) => {
  const { checked, sent, skipped, errors } = result as {
    checked: number;
    sent: number;
    skipped: number;
    errors: number;
  };
  console.log(
    `[reminder-worker] varredura #${job.id ?? '?'} → ${checked} verificados, ${sent} enviados, ${skipped} pulados, ${errors} erros`,
  );
});

reminderWorker.on('failed', (job, err) => {
  console.error(`[reminder-worker] varredura #${job?.id ?? '?'} falhou:`, err);
});

const commercialQueue = new Queue(QUEUES.commercial, { connection });
const commercialWorker = new Worker(QUEUES.commercial, createCommercialProcessor(), {
  connection,
  concurrency: 2,
});

commercialWorker.on('completed', (job, rawResult) => {
  const result = rawResult as { rules: number; ai: number };
  console.log(
    `[commercial-worker] qualificação ${job.data.tenantId} → ${result.rules} regra(s), ${result.ai} IA`,
  );
});

commercialWorker.on('failed', (job, err) => {
  console.error(
    `[commercial-worker] qualificação ${job?.data.tenantId ?? '?'} falhou (tentativa ${job?.attemptsMade ?? '?'}):`,
    err,
  );
});

const commercialSweepQueue = new Queue(QUEUES.commercialSweep, { connection });
const commercialSweepWorker = new Worker(QUEUES.commercialSweep, createCommercialSweepProcessor(), {
  connection,
  concurrency: 1,
});

commercialSweepWorker.on('completed', (job, rawResult) => {
  const result = rawResult as {
    replies: number;
    proposals: number;
    qualifyJobs: number;
  };
  console.log(
    `[commercial-sweep] varredura #${job.id ?? '?'} → ${result.replies} resposta(s), ${result.proposals} proposta(s), ${result.qualifyJobs} qualificação(ões) enfileirada(s)`,
  );
});

commercialSweepWorker.on('failed', (job, err) => {
  console.error(`[commercial-sweep] varredura #${job?.id ?? '?'} falhou:`, err);
});

const followUpQueue = new Queue(QUEUES.followUps, { connection });
const followUpWorker = new Worker(QUEUES.followUps, createFollowUpProcessor(), {
  connection,
  concurrency: 2,
});

followUpWorker.on('completed', (job, rawResult) => {
  const result = rawResult as { sent?: boolean; reason?: string };
  console.log(
    `[followup-worker] acompanhamento ${job.data.followUpId} → ${result.sent ? 'enviado' : `aguardando (${result.reason ?? ''})`}`,
  );
});

// Tentativas esgotadas = falha de infra real (gate de negócio nunca chega
// aqui): o follow-up vira FAILED FALHA_INTERNA — honesto e retryável.
followUpWorker.on('failed', (job, err) => {
  console.error(
    `[followup-worker] acompanhamento ${job?.data.followUpId ?? '?'} falhou (tentativa ${job?.attemptsMade ?? '?'}):`,
    err,
  );
  if (job) void failFollowUpJob(job.data.followUpId);
});

const marketingQueue = new Queue(QUEUES.marketing, { connection });
const marketingWorker = new Worker(QUEUES.marketing, createMarketingProcessor(), {
  connection,
  concurrency: 1,
});

marketingWorker.on('completed', (job, rawResult) => {
  const result = rawResult as { planned: boolean; campaignCount: number };
  console.log(
    `[marketing-worker] plano ${job.data.tenantId} → ${result.planned ? `${result.campaignCount} campanha(s) proposta(s)` : 'sem plano'}`,
  );
});

marketingWorker.on('failed', (job, err) => {
  console.error(
    `[marketing-worker] plano ${job?.data.tenantId ?? '?'} falhou (tentativa ${job?.attemptsMade ?? '?'}):`,
    err,
  );
});

const marketingSweepQueue = new Queue(QUEUES.marketingSweep, { connection });
const marketingSweepWorker = new Worker(QUEUES.marketingSweep, createMarketingSweepProcessor(), {
  connection,
  concurrency: 1,
});

marketingSweepWorker.on('completed', (job, rawResult) => {
  const result = rawResult as { enqueued: number };
  console.log(
    `[marketing-sweep] varredura #${job.id ?? '?'} → ${result.enqueued} planejador(es) enfileirado(s)`,
  );
});

marketingSweepWorker.on('failed', (job, err) => {
  console.error(`[marketing-sweep] varredura #${job?.id ?? '?'} falhou:`, err);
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
  await commercialSweepQueue.add(
    'sweep',
    {},
    {
      jobId: 'commercial-sweep-recurring',
      repeat: { every: 15 * 60_000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  );
  await marketingSweepQueue.add(
    'sweep',
    {},
    {
      jobId: 'marketing-sweep-recurring',
      repeat: { every: 30 * 60_000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  );
  await reminderQueue.add(
    'sweep',
    {},
    {
      jobId: 'appointment-reminders-recurring',
      repeat: { every: 5 * 60_000 },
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
  console.log(
    `[worker] fila "${QUEUES.appointmentReminders}" ativa — lembretes de agendamento a cada 5 min`,
  );
  console.log(`[worker] fila "${QUEUES.commercialSweep}" ativa — varredura comercial a cada 15min`);
  console.log(`[worker] fila "${QUEUES.commercial}" ativa — qualificação diária de contatos`);
  console.log(`[worker] fila "${QUEUES.followUps}" ativa — envio de acompanhamentos aprovados`);
  console.log(
    `[worker] fila "${QUEUES.marketingSweep}" ativa — planejador de marketing a cada 30min`,
  );
  console.log(`[worker] fila "${QUEUES.marketing}" ativa — plano de campanhas por IA`);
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
    await commercialWorker.close();
    await commercialSweepWorker.close();
    await followUpWorker.close();
    await marketingWorker.close();
    await marketingSweepWorker.close();
    await emailQueue.close();
    await emailDlq.close();
    await healthQueue.close();
    await whatsAppReplyQueue.close();
    await campaignQueue.close();
    await campaignSweepQueue.close();
    await evaluationQueue.close();
    await preChartQueue.close();
    await commercialQueue.close();
    await commercialSweepQueue.close();
    await followUpQueue.close();
    await marketingQueue.close();
    await marketingSweepQueue.close();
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
