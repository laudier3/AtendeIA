/**
 * Integração do worker de respostas do WhatsApp (Fase 4): Worker/Queue
 * PRÓPRIOS numa fila `whatsapp-replies-test-<runId>` (nunca a fila real
 * `whatsapp-replies`), banco REAL e fetch SEMPRE mockado — nenhum teste
 * encosta em graph.facebook.com nem api.deepseek.com. Cobre: sucesso
 * (OUTBOUND + conversa OPEN + AIUsage sob o OWNER), degradação honesta
 * (IA 500 → fallback enviado sem AIUsage), skips (conexão PENDING,
 * assinatura CANCELED, cross-tenant) e guards (rate limit injetado,
 * hasOutboundAfter).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 * Este arquivo NÃO toca a fila real `whatsapp-replies` (jobs só em fila
 * de teste) — a fila real pertence ao compose/worker do e2e.
 */
import { randomUUID } from 'node:crypto';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';
import { DEFAULT_NOT_FOUND_TEXT } from '@/lib/ai/commands';
import { createRedisConnection } from '@/lib/redis';
import { encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { DEFAULT_HANDOFF_MESSAGE } from '@/lib/whatsapp/handoff-core';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';
import { processWhatsAppReply } from '@/lib/whatsapp/reply-core';
import type { WhatsAppReplyJobData } from '@/lib/whatsapp/reply-queue';
import { createWhatsAppReplyProcessor } from './whatsapp-processor';

const runId = randomUUID().slice(0, 8);
const TEST_QUEUE = `whatsapp-replies-test-${runId}`;
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';

const ORIGINAL_AI_PROVIDER = process.env.AI_PROVIDER ?? null;
const ORIGINAL_DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY ?? null;

const connection = createRedisConnection(process.env.REDIS_URL ?? '');
const queue = new Queue<WhatsAppReplyJobData>(TEST_QUEUE, { connection });
const queueEvents = new QueueEvents(TEST_QUEUE, { connection });
const worker = new Worker(TEST_QUEUE, createWhatsAppReplyProcessor(), {
  connection,
  concurrency: 1,
});

// Handler SEMPRE anexado (padrão do worker real): sem ele, um job falho
// derrubaria o processo do teste.
worker.on('failed', (job, err) => {
  console.error(`[teste] job ${job?.id ?? '?'} falhou:`, err);
});

const tenantIds: string[] = [];
const userIds: string[] = [];
let starterPlanId = '';
let scenarioCounter = 0;

/** Sobe um job e espera o processamento terminar. */
async function runJob(data: WhatsAppReplyJobData) {
  const job = await queue.add('send-whatsapp-reply', data, { attempts: 1 });
  return job.waitUntilFinished(queueEvents, 15000);
}

/** Mensagem inbound adicional na conversa (sem externalId — fixture). */
function addInbound(conversationId: string, body: string) {
  return prisma.message.create({
    data: { conversationId, direction: 'INBOUND', body },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Stub de fetch roteado por URL (nunca APIs reais): LLM e Graph. Devolve
 * a resposta do LLM ou 500 conforme o cenário; id do OUTBOUND único por
 * cenário (externalId é único GLOBAL no Message).
 */
function stubFetchRoutes(route: { llm: 'ok' | 'fail'; graph: 'ok' | 'fail' }, outboundId: string) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('api.deepseek.com')) {
      if (route.llm === 'ok') {
        return jsonResponse({
          choices: [{ message: { content: 'Olá! Como posso ajudar?' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      }
      return jsonResponse({ error: { message: 'indisponível' } }, 500);
    }
    if (url.includes('graph.facebook.com')) {
      if (route.graph === 'ok') return jsonResponse({ messages: [{ id: outboundId }] });
      return jsonResponse({ error: { message: 'boom' } }, 500);
    }
    return jsonResponse({ error: { message: 'host inesperado' } }, 500);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/**
 * Cenário completo: tenant (+ assinatura) + conexão ACTIVE + OWNER +
 * contato/conversa/mensagem inbound. Varia status de conexão/assinatura
 * para os casos de skip.
 */
async function seedScenario(
  suffix: string,
  opts: {
    connectionStatus?: 'ACTIVE' | 'PENDING_VERIFICATION';
    subscriptionStatus?: 'ACTIVE' | 'CANCELED';
    tokenExpiresAt?: Date;
  } = {},
) {
  scenarioCounter += 1;
  const tenant = await prisma.tenant.create({
    data: { slug: `wa-reply-${suffix}-${runId}`, name: 'WA Reply Tenant', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);

  await prisma.subscription.create({
    data: {
      tenantId: tenant.id,
      planId: starterPlanId,
      status: opts.subscriptionStatus ?? 'ACTIVE',
    },
  });

  const waConnection = await prisma.whatsAppConnection.create({
    data: {
      tenantId: tenant.id,
      phoneNumberId: `55${runId.slice(0, 6)}${String(scenarioCounter).padStart(4, '0')}`,
      businessAccountId: `12${runId.slice(0, 6)}${String(scenarioCounter).padStart(4, '0')}`,
      accessTokenEncrypted: encryptSecret(`EAAG-${runId}`, AUTH_SECRET),
      verifyTokenHash: hashVerifyToken(`verify-${runId}`),
      status: opts.connectionStatus ?? 'ACTIVE',
      ...(opts.tokenExpiresAt ? { tokenExpiresAt: opts.tokenExpiresAt } : {}),
    },
  });

  const user = await prisma.user.create({
    data: {
      name: 'Dono do Tenant',
      email: `wa-reply-${suffix}-${scenarioCounter}@exemplo.com`,
      passwordHash: 'hash-ficticio',
    },
  });
  userIds.push(user.id);
  await prisma.userTenant.create({
    data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' },
  });

  const contact = await prisma.contact.create({
    data: { tenantId: tenant.id, name: 'Cliente Teste', phone: '5511900000000', type: 'LEAD' },
  });
  const conversation = await prisma.conversation.create({
    data: { tenantId: tenant.id, contactId: contact.id, status: 'UNREAD' },
  });
  const inbound = await prisma.message.create({
    data: { conversationId: conversation.id, direction: 'INBOUND', body: 'Olá, tudo bem?' },
  });

  return {
    tenant,
    connection: waConnection,
    conversation,
    inbound,
    ownerId: user.id,
    job: {
      connectionId: waConnection.id,
      conversationId: conversation.id,
      inboundMessageId: inbound.id,
    } satisfies WhatsAppReplyJobData,
  };
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar o token da conexão.');
  }
  // LLM determinístico no teste: deepseek com chave fictícia (o fetch é
  // mockado) — independe do que o .env local define.
  process.env.AI_PROVIDER = 'deepseek';
  process.env.DEEPSEEK_API_KEY = `sk-test-${runId}`;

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

  // Cascade do Tenant limpa contato/conversa/mensagem/agente/AIUsage;
  // User órfão (sem cascade do tenant) é apagado na mão.
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });

  if (ORIGINAL_AI_PROVIDER) process.env.AI_PROVIDER = ORIGINAL_AI_PROVIDER;
  else delete process.env.AI_PROVIDER;
  if (ORIGINAL_DEEPSEEK_KEY) process.env.DEEPSEEK_API_KEY = ORIGINAL_DEEPSEEK_KEY;
  else delete process.env.DEEPSEEK_API_KEY;

  connection.quit();
  await prisma.$disconnect();
});

describe('worker de respostas do WhatsApp (fila própria, fetch mockado)', () => {
  it('sucesso: OUTBOUND persistido + conversa segue UNREAD (responder não é ler) + AIUsage sob o OWNER', async () => {
    const scenario = await seedScenario('ok');
    const outboundId = `wamid_out_${runId}_1`;
    const fetchMock = stubFetchRoutes({ llm: 'ok', graph: 'ok' }, outboundId);

    const result = await runJob(scenario.job);
    expect(result).toEqual({ id: outboundId });

    const outbound = await prisma.message.findUniqueOrThrow({ where: { externalId: outboundId } });
    expect(outbound.direction).toBe('OUTBOUND');
    expect(outbound.body).toBe('Olá! Como posso ajudar?');
    expect(outbound.conversationId).toBe(scenario.conversation.id);

    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    // A resposta da IA não lê pelo humano: o sino segue notificando até
    // abrir a conversa (markConversationRead) ou o sino.
    expect(conversation.status).toBe('UNREAD');
    expect(conversation.lastMessagePreview).toBe('Olá! Como posso ajudar?');

    const usage = await prisma.aIUsage.findFirstOrThrow({
      where: { tenantId: scenario.tenant.id },
    });
    expect(usage.userId).toBe(scenario.ownerId);
    expect(usage.conversationId).toBe(scenario.conversation.id);
    expect(usage.promptTokens).toBe(10);
    expect(usage.completionTokens).toBe(5);
    expect(usage.model).toBe(process.env.AI_MODEL || 'deepseek-chat');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('conversa OPEN antes da resposta continua OPEN (preserveUnread só segura UNREAD)', async () => {
    const scenario = await seedScenario('open-keeps-open');
    // O humano leu ANTES do worker persistir o OUTBOUND: o write automático
    // não deve "re-notificar" (UNREAD) uma conversa já lida.
    await prisma.conversation.update({
      where: { id: scenario.conversation.id },
      data: { status: 'OPEN' },
    });
    const outboundId = `wamid_out_${runId}_open`;
    stubFetchRoutes({ llm: 'ok', graph: 'ok' }, outboundId);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('OPEN');
  });

  it('IA 500 → fallback degradado enviado mesmo assim, sem AIUsage', async () => {
    const scenario = await seedScenario('degraded');
    const outboundId = `wamid_out_${runId}_2`;
    const fetchMock = stubFetchRoutes({ llm: 'fail', graph: 'ok' }, outboundId);

    const result = await runJob(scenario.job);
    expect(result).toEqual({ id: outboundId });

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body.length).toBeGreaterThan(0);
    expect(outbound.externalId).toBe(outboundId);
    expect(await prisma.aIUsage.count({ where: { tenantId: scenario.tenant.id } })).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('conexão PENDING → skip sem nenhum fetch', async () => {
    const scenario = await seedScenario('pending', { connectionStatus: 'PENDING_VERIFICATION' });
    const fetchMock = stubFetchRoutes({ llm: 'ok', graph: 'ok' }, `wamid_out_${runId}_3`);

    expect(await runJob(scenario.job)).toEqual({ id: 'skip:connection' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await prisma.message.count({
        where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
      }),
    ).toBe(0);
  });

  it('token expirado (debug_token) → IA pausada: skip sem nenhum fetch', async () => {
    const scenario = await seedScenario('expired-token', {
      tokenExpiresAt: new Date(Date.now() - 60_000),
    });
    const fetchMock = stubFetchRoutes({ llm: 'ok', graph: 'ok' }, `wamid_out_${runId}_expired`);

    expect(await runJob(scenario.job)).toEqual({ id: 'skip:token-expired' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await prisma.message.count({
        where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
      }),
    ).toBe(0);
  });

  it('assinatura CANCELED → skip sem nenhum fetch', async () => {
    const scenario = await seedScenario('canceled', { subscriptionStatus: 'CANCELED' });
    const fetchMock = stubFetchRoutes({ llm: 'ok', graph: 'ok' }, `wamid_out_${runId}_4`);

    expect(await runJob(scenario.job)).toEqual({ id: 'skip:subscription' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('job cross-tenant (conversa de outro tenant) → skip anti-IDOR', async () => {
    const owner = await seedScenario('cross-owner');
    const other = await seedScenario('cross-other');
    const fetchMock = stubFetchRoutes({ llm: 'ok', graph: 'ok' }, `wamid_out_${runId}_5`);

    // Conexão do tenant "other" com conversa/mensagem do tenant "owner".
    const result = await runJob({
      connectionId: other.connection.id,
      conversationId: owner.conversation.id,
      inboundMessageId: owner.inbound.id,
    });
    expect(result).toEqual({ id: 'skip:conversation' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rate limit injetado (replyLimit=2): a 3ª resposta é pulada', async () => {
    const scenario = await seedScenario('ratelimit');
    const deps = { replyLimit: 2, replyWindowSeconds: 600 };

    // id do OUTBOUND único por envio (externalId é único GLOBAL).
    let graphCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        return jsonResponse({
          choices: [{ message: { content: 'Olá! Como posso ajudar?' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      }
      if (url.includes('graph.facebook.com')) {
        graphCalls += 1;
        return jsonResponse({ messages: [{ id: `wamid_out_${runId}_6_${graphCalls}` }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    // Direto no núcleo (o worker não injeta deps — só o teste precisa).
    // Cada chamada responde a UMA mensagem nova da mesma conversa: o guard
    // hasOutboundAfter não dispara (o OUTBOUND anterior é mais antigo que
    // a mensagem atual) e quem pular a 3ª é o rate limit, de verdade.
    const first = await processWhatsAppReply({ data: scenario.job }, deps);
    const inbound2 = await addInbound(scenario.conversation.id, 'Segunda mensagem');
    const second = await processWhatsAppReply(
      { data: { ...scenario.job, inboundMessageId: inbound2.id } },
      deps,
    );
    const inbound3 = await addInbound(scenario.conversation.id, 'Terceira mensagem');
    const third = await processWhatsAppReply(
      { data: { ...scenario.job, inboundMessageId: inbound3.id } },
      deps,
    );

    expect(first.id).toBe(`wamid_out_${runId}_6_1`);
    expect(second.id).toBe(`wamid_out_${runId}_6_2`);
    expect(third).toEqual({ id: 'skip:rate-limit' });
    expect(fetchMock).toHaveBeenCalledTimes(4); // 2 × (LLM + Graph); a 3ª nem chega
  });

  it('guard hasOutboundAfter: reenfileiramento não envia de novo', async () => {
    const scenario = await seedScenario('guard');
    const outboundId = `wamid_out_${runId}_7`;
    const fetchMock = stubFetchRoutes({ llm: 'ok', graph: 'ok' }, outboundId);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    // Segundo processamento do mesmo job (corrida fila + fallback):
    // o OUTBOUND pós-inbound já existe → skip antes do LLM.
    expect(await runJob(scenario.job)).toEqual({ id: 'skip:already-answered' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      await prisma.message.count({
        where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
      }),
    ).toBe(1);
  });
});

describe('Fase 6: comandos, handoff, tools e memória (fetch mockado)', () => {
  /** Substitui o corpo do inbound semeado — o job aponta para a linha. */
  function setInboundBody(inboundId: string, body: string) {
    return prisma.message.update({ where: { id: inboundId }, data: { body } });
  }

  const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

  function llmOk(content: string) {
    return jsonResponse({ choices: [{ message: { content } }], usage: USAGE });
  }

  it('comando do tenant: resposta fixa SEM chamada ao LLM e sem rate limit', async () => {
    const scenario = await seedScenario('cmd');
    await prisma.agentCommand.create({
      data: {
        tenantId: scenario.tenant.id,
        name: 'endereco',
        description: 'Ver endereço',
        response: 'Rua das Flores, 123.',
      },
    });
    await setInboundBody(scenario.inbound.id, '/endereco');

    // LLM configurado para FALHAR de propósito: se o comando vazasse para
    // a IA, o turno degradaria — o assert de corpo e de 1 fetch pega isso.
    const outboundId = `wamid_out_${runId}_cmd`;
    const fetchMock = stubFetchRoutes({ llm: 'fail', graph: 'ok' }, outboundId);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body).toBe('Rua das Flores, 123.');
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('UNREAD');
    expect(await prisma.aIUsage.count({ where: { tenantId: scenario.tenant.id } })).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1); // só o Graph
  });

  it('comando desconhecido → "Comando não encontrado" sem LLM', async () => {
    const scenario = await seedScenario('cmd-404');
    await setInboundBody(scenario.inbound.id, '/nao-existe');

    const outboundId = `wamid_out_${runId}_cmd404`;
    const fetchMock = stubFetchRoutes({ llm: 'fail', graph: 'ok' }, outboundId);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body).toBe(DEFAULT_NOT_FOUND_TEXT);
    expect(await prisma.aIUsage.count({ where: { tenantId: scenario.tenant.id } })).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('handoff por keyword: confirmação + AWAITING_HUMAN + audit {source: keyword}, sem LLM', async () => {
    const scenario = await seedScenario('handoff-kw');
    await setInboundBody(scenario.inbound.id, 'quero falar com um atendente');

    const outboundId = `wamid_out_${runId}_hk`;
    const fetchMock = stubFetchRoutes({ llm: 'fail', graph: 'ok' }, outboundId);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body).toBe(DEFAULT_HANDOFF_MESSAGE);
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('AWAITING_HUMAN');

    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: scenario.tenant.id, action: 'conversation.handoff' },
    });
    expect(audit?.metadata).toEqual({
      source: 'keyword',
      conversationId: scenario.conversation.id,
    });
    expect(await prisma.aIUsage.count({ where: { tenantId: scenario.tenant.id } })).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('IA pausada: nova mensagem em conversa AWAITING_HUMAN → skip, nada é enviado', async () => {
    const scenario = await seedScenario('awaiting');
    await setInboundBody(scenario.inbound.id, 'ainda não me responderam');
    await prisma.conversation.update({
      where: { id: scenario.conversation.id },
      data: { status: 'AWAITING_HUMAN' },
    });

    const fetchMock = stubFetchRoutes({ llm: 'ok', graph: 'ok' }, `wamid_out_${runId}_aw`);

    expect(await runJob(scenario.job)).toEqual({ id: 'skip:awaiting-human' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await prisma.message.count({
        where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
      }),
    ).toBe(0);
  });

  it('IA pausada: cliente pede para voltar para a IA → conversa reabre (OPEN) e a IA responde', async () => {
    const scenario = await seedScenario('resume-ai');
    await setInboundBody(scenario.inbound.id, 'quero continuar com a ia');
    await prisma.conversation.update({
      where: { id: scenario.conversation.id },
      data: { status: 'AWAITING_HUMAN' },
    });

    const outboundId = `wamid_out_${runId}_resume`;
    stubFetchRoutes({ llm: 'ok', graph: 'ok' }, outboundId);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('OPEN');

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body).toBe('Olá! Como posso ajudar?');

    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: scenario.tenant.id, action: 'conversation.resume_ai' },
    });
    expect(audit?.metadata).toEqual({ conversationId: scenario.conversation.id });
  });

  it('loop de tools: get_services consulta o banco e a 2ª rodada responde com o dado real', async () => {
    const scenario = await seedScenario('tools');
    await prisma.service.create({
      data: { tenantId: scenario.tenant.id, name: 'Corte de cabelo', priceCents: 5000 },
    });
    await setInboundBody(scenario.inbound.id, 'quanto custa o corte?');

    const outboundId = `wamid_out_${runId}_tools`;
    let llmCalls = 0;
    const requests: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        llmCalls += 1;
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (llmCalls === 1) {
          // 1ª rodada: o modelo pede a tool (wire-format tool_calls).
          return jsonResponse({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    { id: 'call_1', function: { name: 'get_services', arguments: '{}' } },
                  ],
                },
              },
            ],
            usage: USAGE,
          });
        }
        return llmOk('O corte custa R$ 50,00.');
      }
      if (url.includes('graph.facebook.com')) {
        return jsonResponse({ messages: [{ id: outboundId }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    // A 2ª chamada ao LLM leva o assistant com tool_calls + a mensagem
    // role:"tool" com o JSON real do banco (nunca texto inventado).
    const secondMessages = requests[1]?.messages as Array<{
      role: string;
      content?: string;
      tool_call_id?: string;
    }>;
    const toolMessage = secondMessages.find((m) => m.role === 'tool');
    expect(toolMessage?.tool_call_id).toBe('call_1');
    expect(toolMessage?.content).toContain('Corte de cabelo');
    expect(toolMessage?.content).toContain('R$ 50,00');

    expect(requests[0]?.tools).toBeDefined();
    expect(requests[1]?.tools).toBeDefined();

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body).toBe('O corte custa R$ 50,00.');

    // Usage agregado das duas rodadas.
    const usage = await prisma.aIUsage.findFirstOrThrow({
      where: { tenantId: scenario.tenant.id },
    });
    expect(usage.promptTokens).toBe(20);
    expect(usage.completionTokens).toBe(10);
    expect(fetchMock).toHaveBeenCalledTimes(3); // 2 LLM + 1 Graph
  });

  it('tenant sem dados de negócio → payload do LLM SEM a chave tools', async () => {
    const scenario = await seedScenario('no-tools'); // sem services/faq/horas

    const outboundId = `wamid_out_${runId}_notools`;
    let llmBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        llmBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return llmOk('Olá! Como posso ajudar?');
      }
      if (url.includes('graph.facebook.com')) {
        return jsonResponse({ messages: [{ id: outboundId }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });
    expect(llmBody).toBeDefined();
    expect(llmBody).not.toHaveProperty('tools');
  });

  it('LLM emite [HANDOFF]: marcador removido do texto + AWAITING_HUMAN + audit {source: llm}', async () => {
    const scenario = await seedScenario('handoff-llm');

    const outboundId = `wamid_out_${runId}_hl`;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        return llmOk('Vou chamar um humano. [HANDOFF]');
      }
      if (url.includes('graph.facebook.com')) {
        return jsonResponse({ messages: [{ id: outboundId }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body).toBe('Vou chamar um humano.'); // [HANDOFF] limpo
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('AWAITING_HUMAN');

    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: scenario.tenant.id, action: 'conversation.handoff' },
    });
    expect(audit?.metadata).toEqual({ source: 'llm', conversationId: scenario.conversation.id });

    // O modelo rodou de verdade → uso registrado (diferente do fallback).
    expect(await prisma.aIUsage.count({ where: { tenantId: scenario.tenant.id } })).toBe(1);
  });

  it('LLM emite SÓ [HANDOFF] → mensagem padrão de handoff enviada', async () => {
    const scenario = await seedScenario('handoff-empty');

    const outboundId = `wamid_out_${runId}_he`;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) return llmOk('[HANDOFF]');
      if (url.includes('graph.facebook.com')) {
        return jsonResponse({ messages: [{ id: outboundId }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const outbound = await prisma.message.findFirstOrThrow({
      where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
    });
    expect(outbound.body).toBe(DEFAULT_HANDOFF_MESSAGE);
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('AWAITING_HUMAN');
  });

  it('memória: preferências persistem no contato e o prompt seguinte traz o bloco MEMÓRIA', async () => {
    const scenario = await seedScenario('memory');
    await setInboundBody(scenario.inbound.id, 'me chamo Ana, até R$ 100');

    const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    let graphCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        requests.push(
          JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> },
        );
        return llmOk('Tudo bem, Ana!');
      }
      if (url.includes('graph.facebook.com')) {
        graphCalls += 1;
        return jsonResponse({ messages: [{ id: `wamid_out_${runId}_mem_${graphCalls}` }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    await runJob(scenario.job);

    // A MESMA mensagem já alimenta a memória do próprio turno.
    const firstSystem = requests[0]?.messages[0]?.content ?? '';
    expect(firstSystem).toContain('MEMÓRIA DO CLIENTE');
    expect(firstSystem).toContain('- Nome: Ana');
    expect(firstSystem).toContain('até R$ 100');

    const contact = await prisma.contact.findUniqueOrThrow({
      where: { id: scenario.conversation.contactId },
    });
    expect(contact.preferences).toMatchObject({ name: 'Ana', priceMax: 100 });

    // Mensagem seguinte: a memória persistida aparece no prompt de novo.
    const inbound2 = await addInbound(scenario.conversation.id, 'e quanto custa a barba?');
    await runJob({ ...scenario.job, inboundMessageId: inbound2.id });

    const secondSystem = requests[1]?.messages[0]?.content ?? '';
    expect(secondSystem).toContain('MEMÓRIA DO CLIENTE');
    expect(secondSystem).toContain('- Nome: Ana');
  });
});

describe('Evolução da IA: regra dos 60 minutos — HUMAN_ACTIVE (spec §15/§16/§19)', () => {
  const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

  function llmOk(content: string) {
    return jsonResponse({ choices: [{ message: { content } }], usage: USAGE });
  }

  /** Substitui o corpo do inbound semeado — o job aponta para a linha. */
  function setInboundBody(inboundId: string, body: string) {
    return prisma.message.update({ where: { id: inboundId }, data: { body } });
  }

  /** Coloca a conversa em atendimento humano com o timestamp dado. */
  async function setHumanActive(scenario: Awaited<ReturnType<typeof seedScenario>>, agoMs: number) {
    await prisma.conversation.update({
      where: { id: scenario.conversation.id },
      data: { status: 'HUMAN_ACTIVE', lastHumanMessageAt: new Date(Date.now() - agoMs) },
    });
  }

  it('dentro da janela: IA COMPLETAMENTE silenciosa → skip:human-active, zero fetch, zero OUTBOUND', async () => {
    const scenario = await seedScenario('human-active-window');
    await setHumanActive(scenario, 10 * 60 * 1000); // 10 min — dentro dos 60
    const fetchMock = stubFetchRoutes({ llm: 'ok', graph: 'ok' }, `wamid_out_${runId}_haw`);

    expect(await runJob(scenario.job)).toEqual({ id: 'skip:human-active' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await prisma.message.count({
        where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
      }),
    ).toBe(0);
    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('HUMAN_ACTIVE'); // nada muda
  });

  it('janela expirada (61 min): a IA retoma SOZINHA — OPEN + resposta + audit reason:window', async () => {
    const scenario = await seedScenario('human-active-expired');
    await setHumanActive(scenario, 61 * 60 * 1000);
    const outboundId = `wamid_out_${runId}_hae`;
    stubFetchRoutes({ llm: 'ok', graph: 'ok' }, outboundId);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('OPEN');

    const resumeAudit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: scenario.tenant.id, action: 'conversation.resume_ai' },
    });
    expect(resumeAudit.metadata).toEqual({
      conversationId: scenario.conversation.id,
      reason: 'window',
    });

    // Resposta enviada de verdade → evento de auditoria da spec §22.
    const responseAudit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: scenario.tenant.id, action: 'ai.response' },
    });
    expect(responseAudit.metadata).toEqual({
      conversationId: scenario.conversation.id,
      degraded: false,
    });
  });

  it('keyword de retorno: cliente pede a IA de volta → retoma na hora (reason:keyword)', async () => {
    const scenario = await seedScenario('human-active-keyword');
    await setHumanActive(scenario, 5 * 60 * 1000); // 5 min — só a keyword libera
    await setInboundBody(scenario.inbound.id, 'quero continuar com a ia');
    const outboundId = `wamid_out_${runId}_hak`;
    stubFetchRoutes({ llm: 'ok', graph: 'ok' }, outboundId);

    expect(await runJob(scenario.job)).toEqual({ id: outboundId });

    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversation.id },
    });
    expect(conversation.status).toBe('OPEN');

    const resumeAudit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: scenario.tenant.id, action: 'conversation.resume_ai' },
    });
    expect(resumeAudit.metadata).toEqual({
      conversationId: scenario.conversation.id,
      reason: 'keyword',
    });
  });

  it('corrida IA × humano: humano assume DURANTE o LLM → skip:ai-blocked, Graph nunca chamado, audit ai.blocked', async () => {
    const scenario = await seedScenario('race-awaiting');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        // O LLM "demora": enquanto roda, o HUMANO responde no painel —
        // a conversa vira AWAITING_HUMAN (handoff já atendido).
        await prisma.conversation.update({
          where: { id: scenario.conversation.id },
          data: { status: 'AWAITING_HUMAN' },
        });
        return llmOk('Olá! Como posso ajudar?');
      }
      if (url.includes('graph.facebook.com')) {
        return jsonResponse({ messages: [{ id: `wamid_out_${runId}_race` }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await runJob(scenario.job)).toEqual({ id: 'skip:ai-blocked' });

    // Graph NUNCA foi chamado: a IA não disputa a conversa com o humano.
    const graphCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes('graph.facebook.com'),
    );
    expect(graphCalls).toHaveLength(0);
    expect(
      await prisma.message.count({
        where: { conversationId: scenario.conversation.id, direction: 'OUTBOUND' },
      }),
    ).toBe(0);

    const blockedAudit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: scenario.tenant.id, action: 'ai.blocked' },
    });
    expect(blockedAudit.metadata).toEqual({
      conversationId: scenario.conversation.id,
      reason: 'awaiting-human',
    });

    // O modelo rodou de verdade → uso registrado mesmo com o envio bloqueado.
    expect(await prisma.aIUsage.count({ where: { tenantId: scenario.tenant.id } })).toBe(1);
  });

  it('corrida IA × humano: humano RESPONDE durante o LLM → skip:ai-blocked com reason human-active', async () => {
    const scenario = await seedScenario('race-human-active');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        await prisma.conversation.update({
          where: { id: scenario.conversation.id },
          data: { status: 'HUMAN_ACTIVE', lastHumanMessageAt: new Date() },
        });
        return llmOk('Olá! Como posso ajudar?');
      }
      if (url.includes('graph.facebook.com')) {
        return jsonResponse({ messages: [{ id: `wamid_out_${runId}_race2` }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await runJob(scenario.job)).toEqual({ id: 'skip:ai-blocked' });

    const graphCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes('graph.facebook.com'),
    );
    expect(graphCalls).toHaveLength(0);

    const blockedAudit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: scenario.tenant.id, action: 'ai.blocked' },
    });
    expect(blockedAudit.metadata).toEqual({
      conversationId: scenario.conversation.id,
      reason: 'human-active',
    });
  });

  it('corrida IA × humano: conversa APAGADA durante o LLM → skip:ai-blocked com reason deleted', async () => {
    const scenario = await seedScenario('race-deleted');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        await prisma.conversation.update({
          where: { id: scenario.conversation.id },
          data: { deletedAt: new Date() },
        });
        return llmOk('Olá! Como posso ajudar?');
      }
      if (url.includes('graph.facebook.com')) {
        return jsonResponse({ messages: [{ id: `wamid_out_${runId}_race3` }] });
      }
      return jsonResponse({ error: { message: 'host inesperado' } }, 500);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await runJob(scenario.job)).toEqual({ id: 'skip:ai-blocked' });

    const graphCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes('graph.facebook.com'),
    );
    expect(graphCalls).toHaveLength(0);

    const blockedAudit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: scenario.tenant.id, action: 'ai.blocked' },
    });
    expect(blockedAudit.metadata).toEqual({
      conversationId: scenario.conversation.id,
      reason: 'deleted',
    });
  });
});
