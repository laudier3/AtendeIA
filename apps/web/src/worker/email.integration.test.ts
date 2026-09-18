/**
 * Integração do worker de e-mails (Fase 8, spec §21): Worker/Queue
 * PRÓPRIOS numa fila `emails-test-<runId>` (nunca a fila real `emails`),
 * banco REAL e fetch SEMPRE mockado — nenhum teste encosta em
 * api.resend.com. Cobre: retry até SENT (attemptCount = tentativas),
 * falha total → FAILED + dead-letter, opt-out re-checado antes do envio
 * (sem fetch) e EmailUsage incrementado só em SENT.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 * Este arquivo NÃO toca as filas reais `emails`/`emails-dlq` (jobs só em
 * filas de teste): quem as oblitera é email-flow.integration.test.ts, o
 * único que enfileira nelas — obliterar aqui também correria risco de
 * apagar jobs do worker de teste daquele arquivo (rodam em paralelo).
 */
import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { afterAll, beforeAll, afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';
import type { EmailJobData } from '@/lib/email/queue';
import { createRedisConnection } from '@/lib/redis';
import { emailHash, hashToken } from '@/lib/email/tokens';
import { getEmailUsage } from '@/lib/email/usage';
import { createEmailProcessor } from './email-processor';

const runId = randomUUID().slice(0, 8);
const TEST_QUEUE = `emails-test-${runId}`;
const ORIGINAL_RESEND_KEY = process.env.RESEND_API_KEY ?? null;
const ORIGINAL_RESEND_FROM = process.env.RESEND_FROM ?? null;

const connection = createRedisConnection(process.env.REDIS_URL ?? '');
const queue = new Queue<EmailJobData>(TEST_QUEUE, { connection });
const dlq = new Queue(TEST_QUEUE + '-dlq', { connection });
const queueEvents = new QueueEvents(TEST_QUEUE, { connection });
const worker = new Worker(TEST_QUEUE, createEmailProcessor({ dlq }), {
  connection,
  concurrency: 1,
});

// Handler SEMPRE anexado (padrão do worker real): sem ele, um job falho
// derrubaria o processo do teste.
worker.on('failed', (job, err) => {
  console.error(`[teste] job ${job?.id ?? '?'} falhou:`, err);
});

const tenantIds: string[] = [];
let starterPlanId = '';

function makeJobData(emailLogId: string, overrides: Partial<EmailJobData> = {}): EmailJobData {
  return {
    emailLogId,
    to: 'destino@exemplo.com',
    subject: 'Assunto de teste',
    html: '<p>corpo</p>',
    template: 'welcome',
    ...overrides,
  };
}

async function createTestTenant(slug: string): Promise<string> {
  const tenant = await prisma.tenant.create({
    data: { slug: `email-${slug}-${runId}`, name: 'Email Test', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  return tenant.id;
}

async function seedEmailLog(overrides: Record<string, unknown> = {}) {
  return prisma.emailLog.create({
    data: {
      template: 'WELCOME',
      to: 'destino@exemplo.com',
      subject: 'Assunto de teste',
      ...overrides,
    },
  });
}

/** Sobe um job e espera o processamento terminar (SENT/FAILED/DLQ). */
async function runJob(jobData: EmailJobData, options: Record<string, unknown> = {}) {
  const job = await queue.add('send-email', jobData, {
    attempts: 1,
    ...options,
  });
  return job.waitUntilFinished(queueEvents, 15000);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeAll(async () => {
  process.env.RESEND_API_KEY = `re_test_${runId}`;
  process.env.RESEND_FROM = 'smartatende <teste@exemplo.com>';

  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await worker.close();
  await queueEvents.close();
  // Obliterar as filas de teste (jobs concluídos/dead-letters do run).
  await queue.obliterate({ force: true });
  await dlq.obliterate({ force: true });
  await queue.close();
  await dlq.close();

  // Cascade do Tenant limpa EmailLog/Campaign/CampaignRecipient/
  // MarketingOptOut/EmailUsage criados pelos testes.
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });

  if (ORIGINAL_RESEND_KEY) process.env.RESEND_API_KEY = ORIGINAL_RESEND_KEY;
  else delete process.env.RESEND_API_KEY;
  if (ORIGINAL_RESEND_FROM) process.env.RESEND_FROM = ORIGINAL_RESEND_FROM;
  else delete process.env.RESEND_FROM;

  connection.quit();
  await prisma.$disconnect();
});

describe('worker de e-mails (fila própria, fetch mockado)', () => {
  it('falha 2x e envia na 3ª: SENT com attemptCount 3, providerMessageId e EmailUsage', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) return jsonResponse({ error: 'boom' }, 500);
      return jsonResponse({ id: 'res_abc123' });
    });
    vi.stubGlobal('fetch', fetchMock);

    const tenantId = await createTestTenant('retry');
    const log = await seedEmailLog({ tenantId });
    await runJob(makeJobData(log.id, { tenantId }), {
      attempts: 3,
      backoff: { type: 'fixed', delay: 50 },
    });

    const updated = await prisma.emailLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(updated.status).toBe('SENT');
    expect(updated.attemptCount).toBe(3);
    expect(updated.providerMessageId).toBe('res_abc123');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await getEmailUsage(tenantId)).toBe(1);
  });

  it('falha em todas as tentativas: EmailLog FAILED sanitizado + job na DLQ', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: 'boom' }, 500));
    vi.stubGlobal('fetch', fetchMock);

    const tenantId = await createTestTenant('fail');
    const log = await seedEmailLog({ tenantId });
    await runJob(makeJobData(log.id, { tenantId }), {
      attempts: 2,
      backoff: { type: 'fixed', delay: 50 },
    });

    const updated = await prisma.emailLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(updated.status).toBe('FAILED');
    expect(updated.error).toBe('Servidor do Resend indisponível (500)');
    expect(updated.attemptCount).toBe(2);
    expect(updated.providerMessageId).toBeNull();

    // Dead letter na DLQ: mesmo payload + erro sanitizado, sem consumer.
    const deadLetters = await dlq.getWaiting();
    expect(deadLetters).toHaveLength(1);
    const deadLetter = deadLetters[0];
    if (!deadLetter) throw new Error('DLQ sem job');
    expect(deadLetter.data.emailLogId).toBe(log.id);
    expect(deadLetter.data.error).toBe('Servidor do Resend indisponível (500)');
    expect(deadLetter.data.html).toBe('<p>corpo</p>');

    // EmailUsage nunca incrementa sem SENT.
    expect(await getEmailUsage(tenantId)).toBe(0);
  });

  it('destinatário com opt-out re-checado: OPTED_OUT sem chamar o fetch', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'res_nunca' }));
    vi.stubGlobal('fetch', fetchMock);

    const tenantId = await createTestTenant('optout');
    const campaign = await prisma.campaign.create({
      data: { tenantId, subject: 'Campanha teste', content: 'corpo', sentAt: new Date() },
    });
    const recipient = await prisma.campaignRecipient.create({
      data: {
        campaignId: campaign.id,
        email: 'opt@exemplo.com',
        consentedAt: new Date(),
        optOutTokenHash: hashToken('token-do-link'),
      },
    });
    // Descadastro registrado DEPOIS do enfileiramento: o sender re-checa
    // no processamento e o e-mail não sai (spec §21/LGPD).
    await prisma.marketingOptOut.create({
      data: { tenantId, emailHash: emailHash('opt@exemplo.com') },
    });

    const log = await seedEmailLog({ tenantId, to: 'opt@exemplo.com' });
    await runJob(
      makeJobData(log.id, { tenantId, recipientId: recipient.id, to: 'opt@exemplo.com' }),
      { attempts: 1 },
    );

    expect(fetchMock).not.toHaveBeenCalled();
    const updated = await prisma.emailLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(updated.status).toBe('OPTED_OUT');
    const recipientUpdated = await prisma.campaignRecipient.findUniqueOrThrow({
      where: { id: recipient.id },
    });
    expect(recipientUpdated.status).toBe('OPTED_OUT');
    expect(await getEmailUsage(tenantId)).toBe(0);
  });

  it('job re-processado de e-mail já SENT é pulado (idempotência)', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'res_idem' }));
    vi.stubGlobal('fetch', fetchMock);

    const tenantId = await createTestTenant('idem');
    const log = await seedEmailLog({ tenantId });
    await runJob(makeJobData(log.id, { tenantId }), { attempts: 1 });

    // Segundo processamento do mesmo jobId (re-enfileiramento tardio):
    // o sender pula sem novo fetch e sem mexer no status SENT.
    const second = await queue.add('send-email', makeJobData(log.id, { tenantId }), {
      attempts: 1,
    });
    await second.waitUntilFinished(queueEvents, 15000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const updated = await prisma.emailLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(updated.status).toBe('SENT');
    expect(updated.attemptCount).toBe(1);
    expect(await getEmailUsage(tenantId)).toBe(1);
  });
});
