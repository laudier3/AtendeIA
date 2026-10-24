/**
 * Worker da fila de avaliações (spec de evolução §4): Worker/Queue
 * PRÓPRIOS numa fila `evaluations-test-<runId>` (nunca a fila real
 * `evaluations`), banco REAL e fetch SEMPRE mockado — nenhum teste
 * encosta em graph.facebook.com. Cobre: sucesso (pergunta enviada +
 * convite marcado como perguntado), skips (convite já perguntado ou
 * respondido, canal PAINEL, janela Meta de 24h fechada, conversa de
 * outro tenant — anti-IDOR) e ausência de envio em todos os skips.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { createRedisConnection } from '@/lib/redis';
import { encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';
import { createEvaluationProcessor, type EvaluationJobInput } from './evaluation-processor';

const runId = randomUUID().slice(0, 8);
const TEST_QUEUE = `evaluations-test-${runId}`;
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';

const connection = createRedisConnection(process.env.REDIS_URL ?? '');
const queue = new Queue<EvaluationJobInput['data']>(TEST_QUEUE, { connection });
const queueEvents = new QueueEvents(TEST_QUEUE, { connection });
const worker = new Worker(TEST_QUEUE, createEvaluationProcessor(), {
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
let scenarioCounter = 0;

/** Sobe um job e espera o processamento terminar. */
async function runJob(data: EvaluationJobInput['data']) {
  const job = await queue.add('send-evaluation-ask', data, { attempts: 1 });
  return job.waitUntilFinished(queueEvents, 15000);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Stub de fetch: SÓ o Graph da Meta é esperado (a pergunta de avaliação
 * nunca passa pelo LLM) — qualquer outro host falha o cenário. */
function stubGraphOnly(outboundId: string) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('graph.facebook.com')) {
      return jsonResponse({ messages: [{ id: outboundId }] });
    }
    return jsonResponse({ error: { message: 'host inesperado' } }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/**
 * Cenário completo: tenant (+ assinatura) + conexão ACTIVE + contato/
 * conversa com mensagem inbound recente (janela Meta aberta). O convite
 * de avaliação é criado direto no banco (o job pede só o inviteId).
 */
async function seedScenario(suffix: string, opts: { inboundAgeMs?: number } = {}) {
  scenarioCounter += 1;
  const tenant = await prisma.tenant.create({
    data: { slug: `eval-w-${suffix}-${runId}`, name: 'Eval Worker Tenant', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);

  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: starterPlanId, status: 'ACTIVE' },
  });

  const connectionRow = await prisma.whatsAppConnection.create({
    data: {
      tenantId: tenant.id,
      phoneNumberId: `55${runId.slice(0, 6)}${String(scenarioCounter).padStart(4, '0')}`,
      businessAccountId: `12${runId.slice(0, 6)}${String(scenarioCounter).padStart(4, '0')}`,
      accessTokenEncrypted: encryptSecret(`EAAG-${runId}`, AUTH_SECRET),
      verifyTokenHash: hashVerifyToken(`verify-${runId}`),
      status: 'ACTIVE',
    },
  });

  const contact = await prisma.contact.create({
    data: { tenantId: tenant.id, name: 'Cliente Avaliação', phone: '5511900000001', type: 'LEAD' },
  });
  const conversation = await prisma.conversation.create({
    data: {
      tenantId: tenant.id,
      contactId: contact.id,
      connectionId: connectionRow.id,
      status: 'OPEN',
    },
  });
  await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'INBOUND',
      body: 'Olá!',
      createdAt: new Date(Date.now() - (opts.inboundAgeMs ?? 60_000)),
    },
  });

  const invite = await prisma.evaluationInvite.create({
    data: {
      tenantId: tenant.id,
      dedupeKey: `conv:${conversation.id}:ai`,
      type: 'AI_SERVICE',
      channel: 'WHATSAPP',
      conversationId: conversation.id,
    },
  });

  return { tenant, connectionRow, conversation, invite };
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar o token da conexão.');
  }
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  closeRealtimePublisher();
  await worker.close();
  await queueEvents.close();
  await queue.obliterate({ force: true });
  await queue.close();

  // Cascade do Tenant limpa contato/conversa/mensagens/convite.
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });

  connection.quit();
  await prisma.$disconnect();
});

describe('worker de perguntas de avaliação (fila própria, fetch mockado)', () => {
  it('sucesso: pergunta enviada e persistida + convite marcado como perguntado', async () => {
    const scenario = await seedScenario('ok');
    const outboundId = `wamid_eval_${runId}_1`;
    const fetchMock = stubGraphOnly(outboundId);

    expect(await runJob({ inviteId: scenario.invite.id })).toEqual({ id: outboundId });

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body).toContain('1 a 5');
    expect(outbound.externalId).toBe(outboundId);

    // A partir daqui a captura aceita a resposta do cliente.
    const invite = await prisma.evaluationInvite.findUniqueOrThrow({
      where: { id: scenario.invite.id },
    });
    expect(invite.sentAt).not.toBeNull();
    expect(invite.status).toBe('PENDING'); // respondida, não — só perguntada

    expect(fetchMock).toHaveBeenCalledTimes(1); // só o Graph, nunca o LLM
  });

  it('convite JÁ perguntado (sentAt preenchido) → skip sem nenhum fetch', async () => {
    const scenario = await seedScenario('sent');
    await prisma.evaluationInvite.update({
      where: { id: scenario.invite.id },
      data: { sentAt: new Date() },
    });
    const fetchMock = stubGraphOnly(`wamid_eval_${runId}_2`);

    expect(await runJob({ inviteId: scenario.invite.id })).toEqual({ skipped: 'not-pending' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('convite RESPONDIDO (ANSWERED) → skip sem envio', async () => {
    const scenario = await seedScenario('answered');
    await prisma.evaluationInvite.update({
      where: { id: scenario.invite.id },
      data: { status: 'ANSWERED', evaluationId: null },
    });
    const fetchMock = stubGraphOnly(`wamid_eval_${runId}_3`);

    expect(await runJob({ inviteId: scenario.invite.id })).toEqual({ skipped: 'not-pending' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('canal PAINEL → skip (estrelas do painel respondem, nunca WhatsApp)', async () => {
    const scenario = await seedScenario('panel');
    await prisma.evaluationInvite.update({
      where: { id: scenario.invite.id },
      data: { channel: 'PANEL' },
    });
    const fetchMock = stubGraphOnly(`wamid_eval_${runId}_4`);

    expect(await runJob({ inviteId: scenario.invite.id })).toEqual({ skipped: 'panel-channel' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('janela Meta de 24h fechada → pergunta adiada (convite continua NÃO perguntado)', async () => {
    const scenario = await seedScenario('window', { inboundAgeMs: 25 * 60 * 60 * 1000 });
    const fetchMock = stubGraphOnly(`wamid_eval_${runId}_5`);

    expect(await runJob({ inviteId: scenario.invite.id })).toEqual({ skipped: 'meta-window' });
    expect(fetchMock).not.toHaveBeenCalled();

    // Nunca se responde o que não foi perguntado: sentAt continua null e a
    // pergunta sai só quando o cliente escrever de novo (janela reaberta).
    const invite = await prisma.evaluationInvite.findUniqueOrThrow({
      where: { id: scenario.invite.id },
    });
    expect(invite.sentAt).toBeNull();
  });

  it('conversa de OUTRO tenant que o canal → skip anti-IDOR, sem envio', async () => {
    const owner = await seedScenario('cross-owner');
    const other = await seedScenario('cross-other');
    // Conversa do tenant "other" apontando para a CONEXÃO do tenant
    // "owner": o canal resolve como owner, a conversa é de outro dono.
    // (O invite de "other" já foi semeado pelo cenário.)
    await prisma.conversation.update({
      where: { id: other.conversation.id },
      data: { connectionId: owner.connectionRow.id },
    });
    const fetchMock = stubGraphOnly(`wamid_eval_${runId}_6`);

    expect(await runJob({ inviteId: other.invite.id })).toEqual({ skipped: 'tenant-mismatch' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
