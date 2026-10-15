/**
 * Integração do pipeline de resposta pelo canal Evolution (provider
 * adapter): o MESMO processWhatsAppReply da Meta com o canal resolvido
 * por loadEvolutionReplyChannel. Postgres/Redis REAIS; fetch stubado por
 * URL (LLM OpenAI-compatible + sendText da Evolution) — a IA "responde"
 * com conteúdo fixo e o envio sai pela Evolution. Caminhos determinísticos
 * (opt-out/handoff) provam que a IA NÃO é chamada fora do caminho dela e
 * que o rate limit por INSTÂNCIA protege só o custo de LLM. Isolamento:
 * conversa de outro tenant → skip, instância inexistente → retryável,
 * Evolution não configurada → skip.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { hashVerifyToken } from '@/lib/whatsapp/crypto';
import { isWhatsAppOptedOut, MARKETING_OPT_OUT_REPLY } from '@/lib/whatsapp/marketing-opt-out';
import { DEFAULT_HANDOFF_MESSAGE } from '@/lib/whatsapp/handoff-core';
import { processWhatsAppReply } from '@/lib/whatsapp/reply-core';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';

const runId = randomUUID().slice(0, 8);

const SAVED_EVOLUTION_URL = process.env.EVOLUTION_API_URL;
const SAVED_EVOLUTION_KEY = process.env.EVOLUTION_API_KEY;
const SAVED_DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY;

const tenantIds: string[] = [];
let starterPlanId = '';
let scenarioCounter = 0;

// Telefone SÓ com dígitos (runId é hex; o Baileys exige JID numérico).
const PHONE = `55119${[...runId.replace(/-/g, '')]
  .map((char) => String(char.charCodeAt(0) % 10))
  .join('')
  .slice(0, 7)}`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Scenario = {
  tenantId: string;
  instanceId: string;
  instanceName: string;
  conversationId: string;
  inboundMessageId: string;
};

/**
 * Cenário isolado por teste: tenant + assinatura + instância Evolution +
 * contato + conversa OPEN + inbound. Cada teste usa o PRÓPRIO tenant
 * porque EvolutionInstance é @@unique por tenantId (e o rate limit de
 * respostas é por instância — sem vazamento entre testes).
 */
async function seedScenario(opts: {
  instanceState?: 'CONNECTED' | 'DISCONNECTED';
  conversationStatus?: 'OPEN' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE';
  inboundBody?: string;
}): Promise<Scenario> {
  scenarioCounter += 1;
  const tenant = await prisma.tenant.create({
    data: {
      slug: `evo-reply-${scenarioCounter}-${runId}`,
      name: 'Evolution Reply Tenant',
      planId: starterPlanId,
    },
  });
  tenantIds.push(tenant.id);
  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: starterPlanId, status: 'ACTIVE' },
  });

  const instance = await prisma.evolutionInstance.create({
    data: {
      tenantId: tenant.id,
      instanceName: `st-reply-${scenarioCounter}-${runId}`,
      webhookSecretHash: hashVerifyToken(`reply-secret-${scenarioCounter}-${runId}`),
      state: opts.instanceState ?? 'CONNECTED',
      phone: PHONE,
    },
  });

  const contact = await prisma.contact.create({
    data: { tenantId: tenant.id, name: 'Cliente Evolution', phone: PHONE, type: 'LEAD' },
  });
  const conversation = await prisma.conversation.create({
    data: {
      tenantId: tenant.id,
      contactId: contact.id,
      status: opts.conversationStatus ?? 'OPEN',
      evolutionInstanceId: instance.id,
    },
  });
  const inbound = await prisma.message.create({
    data: {
      conversationId: conversation.id,
      direction: 'INBOUND',
      body: opts.inboundBody ?? 'Oi, tudo bem?',
    },
  });

  return {
    tenantId: tenant.id,
    instanceId: instance.id,
    instanceName: instance.instanceName,
    conversationId: conversation.id,
    inboundMessageId: inbound.id,
  };
}

/** LLM stubado (resposta fixa) + sendText da Evolution capturado. */
function stubProviderFetch(): {
  sendBodies: Array<Record<string, unknown>>;
  llmCalls: () => number;
} {
  const sendBodies: Array<Record<string, unknown>> = [];
  let llmCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/chat/completions')) {
        llmCalls += 1;
        return jsonResponse({
          choices: [{ message: { content: 'Olá! Estou aqui para ajudar.' } }],
          usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
        });
      }
      if (url.includes('/message/sendText/')) {
        sendBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse({ key: { id: 'BAE5SEND1' } });
      }
      throw new Error(`fetch inesperado no teste: ${url}`);
    }),
  );
  return { sendBodies, llmCalls: () => llmCalls };
}

beforeAll(async () => {
  process.env.EVOLUTION_API_URL = 'https://evolution.reply.test';
  process.env.EVOLUTION_API_KEY = `global-reply-key-${runId}`;
  if (!process.env.DEEPSEEK_API_KEY) {
    process.env.DEEPSEEK_API_KEY = `deepseek-key-${runId}`;
  }
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  process.env.EVOLUTION_API_URL = SAVED_EVOLUTION_URL;
  process.env.EVOLUTION_API_KEY = SAVED_EVOLUTION_KEY;
  if (SAVED_DEEPSEEK_KEY === undefined) {
    delete process.env.DEEPSEEK_API_KEY;
  } else {
    process.env.DEEPSEEK_API_KEY = SAVED_DEEPSEEK_KEY;
  }
  closeRealtimePublisher();
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

describe('resposta automática pelo canal Evolution', () => {
  it('pipeline completo: IA responde via sendText e o OUTBOUND persiste com externalId escopado', async () => {
    const scenario = await seedScenario({});
    const { sendBodies, llmCalls } = stubProviderFetch();

    const result = await processWhatsAppReply({
      data: {
        evolutionInstanceId: scenario.instanceId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });

    expect(result.id).toBe(`ev:${scenario.instanceId}:BAE5SEND1`);
    expect(llmCalls()).toBe(1);
    expect(sendBodies).toEqual([{ number: PHONE, text: 'Olá! Estou aqui para ajudar.' }]);

    const outbound = await prisma.message.findFirst({
      where: { conversationId: scenario.conversationId, direction: 'OUTBOUND' },
    });
    expect(outbound).not.toBeNull();
    expect(outbound?.externalId).toBe(`ev:${scenario.instanceId}:BAE5SEND1`);
    expect(outbound?.body).toBe('Olá! Estou aqui para ajudar.');
  });

  it('opt-out (SAIR) responde SEM IA e registra o descadastro (política Meta no canal novo)', async () => {
    const scenario = await seedScenario({ inboundBody: 'SAIR' });
    const { sendBodies, llmCalls } = stubProviderFetch();

    const result = await processWhatsAppReply({
      data: {
        evolutionInstanceId: scenario.instanceId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });

    expect(result.id).toBe(`ev:${scenario.instanceId}:BAE5SEND1`);
    expect(llmCalls()).toBe(0); // caminho determinístico — nenhum token gasto
    expect(sendBodies).toEqual([{ number: PHONE, text: MARKETING_OPT_OUT_REPLY }]);
    expect(await isWhatsAppOptedOut(scenario.tenantId, PHONE)).toBe(true);
  });

  it('handoff por keyword envia a mensagem padrão e marca AWAITING_HUMAN (sem IA)', async () => {
    const scenario = await seedScenario({ inboundBody: 'quero falar com um atendente' });
    const { sendBodies, llmCalls } = stubProviderFetch();

    const result = await processWhatsAppReply({
      data: {
        evolutionInstanceId: scenario.instanceId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });

    expect(result.id).toBe(`ev:${scenario.instanceId}:BAE5SEND1`);
    expect(llmCalls()).toBe(0);
    expect(sendBodies).toEqual([{ number: PHONE, text: DEFAULT_HANDOFF_MESSAGE }]);

    const conversation = await prisma.conversation.findUniqueOrThrow({
      where: { id: scenario.conversationId },
      select: { status: true },
    });
    expect(conversation.status).toBe('AWAITING_HUMAN');
  });

  it('rate limit POR INSTÂNCIA: a 2ª resposta de IA na janela vira skip:rate-limit', async () => {
    const scenario = await seedScenario({});
    // Segunda conversa do MESMO tenant/instância (mesma chave de rate limit).
    const contact2 = await prisma.contact.create({
      data: {
        tenantId: scenario.tenantId,
        name: 'Cliente 2',
        phone: `55${PHONE.slice(2)}9`,
        type: 'LEAD',
      },
    });
    const conversation2 = await prisma.conversation.create({
      data: {
        tenantId: scenario.tenantId,
        contactId: contact2.id,
        status: 'OPEN',
        evolutionInstanceId: scenario.instanceId,
      },
    });
    const inbound2 = await prisma.message.create({
      data: { conversationId: conversation2.id, direction: 'INBOUND', body: 'Oi, quero ajuda' },
    });

    const { sendBodies, llmCalls } = stubProviderFetch();
    const deps = { replyLimit: 1, replyWindowSeconds: 600 };

    const first = await processWhatsAppReply(
      {
        data: {
          evolutionInstanceId: scenario.instanceId,
          conversationId: scenario.conversationId,
          inboundMessageId: scenario.inboundMessageId,
        },
      },
      deps,
    );
    expect(first.id).toBe(`ev:${scenario.instanceId}:BAE5SEND1`);

    const second = await processWhatsAppReply(
      {
        data: {
          evolutionInstanceId: scenario.instanceId,
          conversationId: conversation2.id,
          inboundMessageId: inbound2.id,
        },
      },
      deps,
    );
    expect(second).toEqual({ id: 'skip:rate-limit' });

    expect(llmCalls()).toBe(1); // a 2ª nem chegou ao LLM
    expect(sendBodies).toHaveLength(1);
  });

  it('instância fora de CONNECTED → skip:connection sem rede nem IA', async () => {
    const scenario = await seedScenario({ instanceState: 'DISCONNECTED' });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('fetch real chamado no teste de skip'))),
    );

    const result = await processWhatsAppReply({
      data: {
        evolutionInstanceId: scenario.instanceId,
        conversationId: scenario.conversationId,
        inboundMessageId: scenario.inboundMessageId,
      },
    });

    expect(result).toEqual({ id: 'skip:connection' });
  });

  it('Evolution não configurada no servidor → skip:not-configured', async () => {
    const scenario = await seedScenario({});
    const savedUrl = process.env.EVOLUTION_API_URL;
    delete process.env.EVOLUTION_API_URL;
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new Error('fetch real chamado no teste de config'))),
      );

      const result = await processWhatsAppReply({
        data: {
          evolutionInstanceId: scenario.instanceId,
          conversationId: scenario.conversationId,
          inboundMessageId: scenario.inboundMessageId,
        },
      });

      expect(result).toEqual({ id: 'skip:not-configured' });
    } finally {
      process.env.EVOLUTION_API_URL = savedUrl;
    }
  });

  it('conversa de OUTRO tenant → skip:conversation (isolamento no pipeline)', async () => {
    const scenarioA = await seedScenario({});
    const scenarioB = await seedScenario({});
    const { sendBodies, llmCalls } = stubProviderFetch();

    const result = await processWhatsAppReply({
      data: {
        evolutionInstanceId: scenarioA.instanceId,
        conversationId: scenarioB.conversationId,
        inboundMessageId: scenarioB.inboundMessageId,
      },
    });

    expect(result).toEqual({ id: 'skip:conversation' });
    expect(llmCalls()).toBe(0);
    expect(sendBodies).toHaveLength(0);
  });

  it('instância inexistente → erro retryável (corrida com o webhook)', async () => {
    const scenario = await seedScenario({});
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('fetch real chamado no teste de corrida'))),
    );

    await expect(
      processWhatsAppReply({
        data: {
          evolutionInstanceId: '00000000-0000-4000-8000-000000000000',
          conversationId: scenario.conversationId,
          inboundMessageId: scenario.inboundMessageId,
        },
      }),
    ).rejects.toThrow('Instância Evolution não encontrada');
  });
});
