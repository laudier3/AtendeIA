/**
 * Integração do service layer das instâncias Evolution (Fase Evolution):
 * Postgres/Redis REAIS, Evolution SEMPRE mockada por fetch stubado por
 * URL (contrato da v2). Contratos sob teste: instância ÚNICA por tenant
 * (@@unique tenantId — a violação P2002 é barrada no próprio schema),
 * gate de assinatura + limite do plano COMPARTILHADO com a Meta, QR
 * gravado ENCRIPTADO (nunca plaintext), view SEM secrets, refresh do QR
 * por TTL/force e por count do webhook, recuperação de instância perdida
 * (404 → recria com o MESMO nome), logout/delete com best-effort remoto e
 * autenticação do webhook por HASH do segredo.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { prisma } from '@smartatende/database';
import {
  applyEvolutionConnectionUpdate,
  applyEvolutionQrUpdate,
  connectEvolutionInstance,
  deleteEvolutionInstance,
  disconnectEvolutionInstance,
  getEvolutionInstanceForWebhook,
  getEvolutionQr,
  resetQrFetchCooldown,
  EvolutionNotConfiguredError,
} from '@/lib/evolution/evolution-instance';
import { EvolutionApiError } from '@/lib/evolution/evolution-client';
import { NoActiveSubscriptionError } from '@/lib/subscription';
import { WhatsAppLimitReachedError } from '@/lib/whatsapp/connection';
import { encryptSecret, decryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const BASE_URL = 'https://evolution.instance.test';
const APIKEY = `global-key-${runId}-secreta`;

const SAVED_EVOLUTION_URL = process.env.EVOLUTION_API_URL;
const SAVED_EVOLUTION_KEY = process.env.EVOLUTION_API_KEY;

const tenantIds: string[] = [];
const planIds: string[] = [];
let starterPlanId = '';
let scenarioCounter = 0;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Roteia o fetch pela URL como a v2 real faria; registra create bodies. */
let qrCounter = 0;
let createBodies: Array<Record<string, unknown>> = [];
let fetchMock: ReturnType<typeof vi.fn>;

function stubEvolution() {
  qrCounter = 0;
  createBodies = [];
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.includes('/instance/create')) {
      createBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({ instance: { instanceName: 'criada' } });
    }
    if (url.includes('/webhook/set/')) {
      return jsonResponse({ webhook: { url: 'configurado' } });
    }
    if (url.includes('/instance/connect/')) {
      qrCounter += 1;
      return jsonResponse({ qrcode: { base64: `QRBASE64_${qrCounter}`, count: qrCounter } });
    }
    if (url.includes('/instance/logout/')) {
      return new Response(null, { status: 204 });
    }
    if (url.includes('/instance/delete/')) {
      return new Response(null, { status: 204 });
    }
    throw new Error(`fetch inesperado no teste: ${method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
}

function fetchCalls(marker: string): number {
  return fetchMock.mock.calls.filter((call) => String(call[0]).includes(marker)).length;
}

async function seedTenant(prefix: string): Promise<string> {
  scenarioCounter += 1;
  const tenant = await prisma.tenant.create({
    data: {
      slug: `${prefix}-${scenarioCounter}-${runId}`,
      name: 'Evolution Tenant',
      planId: starterPlanId,
    },
  });
  tenantIds.push(tenant.id);
  return tenant.id;
}

async function seedSubscription(tenantId: string, planId = starterPlanId): Promise<void> {
  await prisma.subscription.create({
    data: { tenantId, planId, status: 'ACTIVE' },
  });
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar token/QR.');
  }
  process.env.EVOLUTION_API_URL = BASE_URL;
  process.env.EVOLUTION_API_KEY = APIKEY;
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  process.env.EVOLUTION_API_URL = SAVED_EVOLUTION_URL;
  process.env.EVOLUTION_API_KEY = SAVED_EVOLUTION_KEY;
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.plan.deleteMany({ where: { id: { in: planIds } } });
  await prisma.$disconnect();
});

describe('connectEvolutionInstance', () => {
  it('primeira conexão: cria a linha, configura o webhook e guarda o QR ENCRIPTADO — view sem secrets', async () => {
    stubEvolution();
    const tenantId = await seedTenant('evo-conn');
    await seedSubscription(tenantId);

    const view = await connectEvolutionInstance(tenantId);

    expect(view.state).toBe('CONNECTING');
    expect(view.phone).toBeNull();

    // Ordem remota: criar instância → reforço do webhook → pedir o QR.
    expect(fetchCalls('/instance/create')).toBe(1);
    expect(fetchCalls('/webhook/set/')).toBe(1);
    expect(fetchCalls('/instance/connect/')).toBe(1);

    // O create levou o contrato completo: Baileys, QR, token próprio e o
    // webhook com o segredo no header customizado — byEvents FALSE (URL
    // exata: a Evolution real appenda o sufixo do evento quando true).
    const createBody = createBodies[0] as {
      instanceName: string;
      qrcode: boolean;
      integration: string;
      token: string;
      webhook: {
        url: string;
        byEvents: boolean;
        headers: Record<string, string>;
        events: string[];
      };
    };
    expect(createBody.integration).toBe('WHATSAPP-BAILEYS');
    expect(createBody.qrcode).toBe(true);
    expect(createBody.token).toBeTruthy();
    expect(createBody.webhook.byEvents).toBe(false);
    expect(createBody.webhook.headers['X-Smartatende-Webhook-Secret']).toBeTruthy();
    expect(createBody.webhook.events).toEqual([
      'QRCODE_UPDATED',
      'CONNECTION_UPDATE',
      'MESSAGES_UPSERT',
    ]);
    expect(createBody.webhook.url).toBe(
      `${process.env.APP_URL}/api/webhooks/evolution/${view.instanceName}`,
    );

    // Banco: token E QR encriptados (formato v1:), segredo só como hash
    // SHA-256 do valor enviado no header — o hash É a credencial.
    const row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(row.tokenEncrypted).toMatch(/^v1\./);
    expect(row.qrEncrypted).toMatch(/^v1\./);
    expect(row.qrEncrypted).not.toContain('QRBASE64_1');
    expect(row.webhookSecretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.webhookSecretHash).toBe(
      hashVerifyToken(createBody.webhook.headers['X-Smartatende-Webhook-Secret'] as string),
    );

    // A view NÃO carrega secrets (nem por acidente em JSON extra).
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain('QRBASE64_1');
    expect(serialized).not.toContain('v1.');
    expect(serialized).not.toContain(createBody.token);
    expect(serialized).not.toContain('tokenEncrypted');
    expect(serialized).not.toContain('webhookSecretHash');
    expect(serialized).not.toContain(APIKEY);
  });

  it('segunda conexão reutiliza a MESMA instância e o schema barra duplicata (P2002)', async () => {
    stubEvolution();
    const tenantId = await seedTenant('evo-unica');
    await seedSubscription(tenantId);

    await connectEvolutionInstance(tenantId);
    const hashDepoisDaPrimeira = await prisma.evolutionInstance.findUniqueOrThrow({
      where: { tenantId },
      select: { webhookSecretHash: true },
    });
    await connectEvolutionInstance(tenantId);

    expect(await prisma.evolutionInstance.count({ where: { tenantId } })).toBe(1);

    // Reconexão: REAFIRMA o webhook (rotação do segredo — corrige config
    // antiga na Evolution) e pediu QR novo — caminho de refresh.
    expect(fetchCalls('/webhook/set/')).toBe(2);
    expect(fetchCalls('/instance/connect/')).toBe(2);
    const hashDepoisDaReconexao = await prisma.evolutionInstance.findUniqueOrThrow({
      where: { tenantId },
      select: { webhookSecretHash: true },
    });
    expect(hashDepoisDaReconexao.webhookSecretHash).not.toBe(
      hashDepoisDaPrimeira.webhookSecretHash,
    );

    // A garantia de "nunca duas instâncias por tenant" vive no schema:
    // a criação direta de outra linha colide no @@unique([tenantId]).
    await expect(
      prisma.evolutionInstance.create({
        data: {
          tenantId,
          instanceName: 'st-outra-qualquer',
          webhookSecretHash: hashVerifyToken('segredo'),
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('QR no formato REAL do /instance/connect (base64+count no TOPO) é aceito', async () => {
    // A Evolution 2.2.3 devolve o QR no topo do JSON — diferente do
    // webhook QRCODE_UPDATED, que aninha em `qrcode`. Os dois valem.
    qrCounter = 0;
    createBodies = [];
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/instance/create')) {
        createBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse({ instance: { instanceName: 'criada' } });
      }
      if (url.includes('/webhook/set/')) {
        return jsonResponse({ webhook: { url: 'configurado' } });
      }
      if (url.includes('/instance/connect/')) {
        return jsonResponse({ base64: 'QR_TOPO_1', count: 1 });
      }
      throw new Error(`fetch inesperado no teste: ${String(init?.method)} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const tenantId = await seedTenant('evo-topo');
    await seedSubscription(tenantId);

    const view = await connectEvolutionInstance(tenantId);
    expect(view.state).toBe('CONNECTING');

    const row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(row.qrCount).toBe(1);
    expect(row.qrEncrypted).toMatch(/^v1\./);

    const after = await getEvolutionQr(tenantId);
    expect(after.qr?.base64).toBe('QR_TOPO_1');
    expect(after.instance?.state).toBe('CONNECTING');
  });

  it('QR ainda não gerado ({count:0} sem imagem, Baileys conectando) → null SEM erro', async () => {
    // Resposta real observada na Evolution 2.2.3 logo após o create: o QR
    // só nasce quando o Baileys conecta — não é erro, o polling tenta de
    // novo (TTL) e o estado fica CONNECTING limpo.
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/instance/create')) {
        return jsonResponse({ instance: { instanceName: 'criada' } });
      }
      if (url.includes('/webhook/set/')) {
        return jsonResponse({ webhook: { url: 'configurado' } });
      }
      if (url.includes('/instance/connect/')) {
        return jsonResponse({ count: 0 });
      }
      throw new Error(`fetch inesperado no teste: ${String(init?.method)} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const tenantId = await seedTenant('evo-nasce');
    await seedSubscription(tenantId);

    const view = await connectEvolutionInstance(tenantId);
    expect(view.state).toBe('CONNECTING');

    const row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(row.lastError).toBeNull();
    expect(row.qrEncrypted).toBeNull();

    const { instance, qr } = await getEvolutionQr(tenantId);
    expect(instance?.state).toBe('CONNECTING');
    expect(qr).toBeNull();
  });

  it('sem QR ainda, o polling respeita o cooldown (não reinicia o Baileys a cada poll)', async () => {
    // Cada GET /instance/connect REINICIA a sessão do Baileys na Evolution
    // real — o polling de 5s sem cooldown mata o QR antes de nascer (loop
    // de ChannelStartupService + count preso em 0, visto em produção).
    // O clique (connect) e o `force` SEMPRE falam com o provedor; só o
    // polling sem-QR espera o cooldown.
    let connectCalls = 0;
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/instance/create')) {
        return jsonResponse({ instance: { instanceName: 'criada' } });
      }
      if (url.includes('/webhook/set/')) {
        return jsonResponse({ webhook: { url: 'ok' } });
      }
      if (url.includes('/instance/connect/')) {
        connectCalls += 1;
        return jsonResponse({ count: 0 });
      }
      throw new Error(`fetch inesperado no teste: ${String(init?.method)} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const tenantId = await seedTenant('evo-cooldown');
    await seedSubscription(tenantId);

    await connectEvolutionInstance(tenantId); // connect #1 (marca o cooldown)
    expect(connectCalls).toBe(1);

    // Poll logo em seguida (card de 5s): NÃO repete o connect — sem isso,
    // cada poll reiniciaria a sessão do Baileys antes do QR nascer.
    const first = await getEvolutionQr(tenantId);
    expect(first.qr).toBeNull();
    expect(first.instance?.state).toBe('CONNECTING');
    expect(connectCalls).toBe(1);

    // force (botão "Gerar novo QR") IGNORA o cooldown.
    await getEvolutionQr(tenantId, { force: true });
    expect(connectCalls).toBe(2);

    // Cooldown vencido: o polling volta a tentar sozinho.
    resetQrFetchCooldown();
    await getEvolutionQr(tenantId);
    expect(connectCalls).toBe(3);
  });

  it('sem assinatura ativa → NoActiveSubscriptionError e NADA é criado (nem remoto)', async () => {
    stubEvolution();
    const tenantId = await seedTenant('evo-subs');

    await expect(connectEvolutionInstance(tenantId)).rejects.toBeInstanceOf(
      NoActiveSubscriptionError,
    );
    expect(await prisma.evolutionInstance.count({ where: { tenantId } })).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('limite COMPARTILHADO com a Meta (whatsappNumbers=1 + conexão Meta) → WhatsAppLimitReachedError', async () => {
    stubEvolution();
    const plan = await prisma.plan.create({
      data: {
        code: `evo-limit-${runId}`,
        name: 'Evolution Limit',
        priceCents: 9900,
        limits: { whatsappNumbers: 1 },
        active: false,
      },
    });
    planIds.push(plan.id);

    const tenantId = await seedTenant('evo-limite');
    await seedSubscription(tenantId, plan.id);
    await prisma.whatsAppConnection.create({
      data: {
        tenantId,
        phoneNumberId: `wpn-${runId}`,
        businessAccountId: `12${runId.slice(0, 6)}`,
        accessTokenEncrypted: encryptSecret(`EAAG-${runId}`, AUTH_SECRET),
        verifyTokenHash: `verify-${runId}`,
        status: 'ACTIVE',
      },
    });

    await expect(connectEvolutionInstance(tenantId)).rejects.toBeInstanceOf(
      WhatsAppLimitReachedError,
    );
    expect(await prisma.evolutionInstance.count({ where: { tenantId } })).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falha remota na criação marca ERROR com mensagem sanitizada e relança', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ response: { message: [`Erro interno com a chave ${APIKEY}`] } }, 500),
      ),
    );
    const tenantId = await seedTenant('evo-erro');
    await seedSubscription(tenantId);

    await expect(connectEvolutionInstance(tenantId)).rejects.toBeInstanceOf(EvolutionApiError);

    const row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(row.state).toBe('ERROR');
    expect(row.lastError).not.toContain(APIKEY);
    expect(row.lastError).not.toContain('v1:');
  });

  it('instância perdida na Evolution (404 no QR) → recria remota com o MESMO nome e segredo novo', async () => {
    const tenantId = await seedTenant('evo-recreate');
    await seedSubscription(tenantId);
    const seeded = await prisma.evolutionInstance.create({
      data: {
        tenantId,
        instanceName: `st-recreate-${runId}`,
        tokenEncrypted: encryptSecret('token-antigo', AUTH_SECRET),
        webhookSecretHash: hashVerifyToken('segredo-antigo'),
        qrCount: 2,
        state: 'CONNECTING',
      },
    });

    let connectCalls = 0;
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/instance/connect/')) {
          connectCalls += 1;
          if (connectCalls === 1) {
            return jsonResponse({ response: { message: ['Instance not found'] } }, 404);
          }
          return jsonResponse({ qrcode: { base64: 'QRBASE64_RECRIADO', count: 9 } });
        }
        if (url.includes('/instance/create')) {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return jsonResponse({ instance: { instanceName: 'recriada' } });
        }
        if (url.includes('/webhook/set/')) {
          return jsonResponse({ webhook: { url: 'ok' } });
        }
        throw new Error(`fetch inesperado: ${url}`);
      }),
    );

    const view = await connectEvolutionInstance(tenantId);

    expect(view.state).toBe('CONNECTING');
    expect(connectCalls).toBe(2); // 404 → recria → novo QR
    // Recriação com o MESMO nome (a linha do banco não muda) e segredo novo.
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.['instanceName']).toBe(seeded.instanceName);

    const row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(row.instanceName).toBe(seeded.instanceName);
    expect(row.webhookSecretHash).not.toBe(hashVerifyToken('segredo-antigo'));
    expect(row.tokenEncrypted).not.toBe(seeded.tokenEncrypted);
    expect(row.state).toBe('CONNECTING');
  });

  it('sem EVOLUTION_API_URL/KEY no servidor → EvolutionNotConfiguredError', async () => {
    const tenantId = await seedTenant('evo-noconf');
    await seedSubscription(tenantId);
    const savedUrl = process.env.EVOLUTION_API_URL;
    delete process.env.EVOLUTION_API_URL;
    try {
      await expect(connectEvolutionInstance(tenantId)).rejects.toBeInstanceOf(
        EvolutionNotConfiguredError,
      );
    } finally {
      process.env.EVOLUTION_API_URL = savedUrl;
    }
  });
});

describe('QR (getEvolutionQr)', () => {
  it('TTL vencido refaz o fetch; force ignora o TTL; CONNECTED nunca devolve QR', async () => {
    stubEvolution();
    const tenantId = await seedTenant('evo-qr');
    await seedSubscription(tenantId);

    await connectEvolutionInstance(tenantId); // grava QRBASE64_1 (count 1)

    // Fresco (idade < TTL): devolve o guardado sem novo fetch.
    const fresh = await getEvolutionQr(tenantId);
    expect(fresh.qr?.base64).toBe('QRBASE64_1');
    expect(fetchCalls('/instance/connect/')).toBe(1);

    // force: novo QR na hora (botão "Gerar novo QR").
    const forced = await getEvolutionQr(tenantId, { force: true });
    expect(forced.qr?.base64).toBe('QRBASE64_2');
    expect(fetchCalls('/instance/connect/')).toBe(2);

    // TTL vencido (45s): o polling refaz sozinho — QR não fica velho na tela.
    await prisma.evolutionInstance.update({
      where: { tenantId },
      data: { qrGeneratedAt: new Date(Date.now() - 60_000) },
    });
    const expired = await getEvolutionQr(tenantId);
    expect(expired.qr?.base64).toBe('QRBASE64_3');
    expect(fetchCalls('/instance/connect/')).toBe(3);

    // Conectado: QR some do banco e da resposta (nada de QR válido parado).
    await applyEvolutionConnectionUpdate(
      (await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } })).id,
      { state: 'CONNECTED', remoteJid: '5511999990000' },
    );
    const connected = await getEvolutionQr(tenantId);
    expect(connected.qr).toBeNull();
    expect(connected.instance?.phone).toBe('5511999990000');
    expect(fetchCalls('/instance/connect/')).toBe(3); // sem fetch para CONNECTED
  });
});

describe('estado da conexão', () => {
  it('CONNECTED preenche o número e limpa o QR; DISCONNECTED limpa o número', async () => {
    stubEvolution();
    const tenantId = await seedTenant('evo-estado');
    await seedSubscription(tenantId);
    await connectEvolutionInstance(tenantId); // CONNECTING + QR gravado

    const row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(row.qrEncrypted).toBeTruthy();

    await applyEvolutionConnectionUpdate(row.id, {
      state: 'CONNECTED',
      remoteJid: '5511988887777',
    });
    const connected = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(connected.state).toBe('CONNECTED');
    expect(connected.phone).toBe('5511988887777');
    expect(connected.remoteJid).toBe('5511988887777');
    expect(connected.qrEncrypted).toBeNull();
    expect(connected.qrGeneratedAt).toBeNull();

    await applyEvolutionConnectionUpdate(row.id, { state: 'DISCONNECTED', remoteJid: null });
    const disconnected = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(disconnected.state).toBe('DISCONNECTED');
    expect(disconnected.phone).toBeNull();
    expect(disconnected.remoteJid).toBeNull();
  });

  it('QRCODE_UPDATED do webhook só aplica count MAIOR (QR velho não regride)', async () => {
    const tenantId = await seedTenant('evo-qrupd');
    await seedSubscription(tenantId);
    const row = await prisma.evolutionInstance.create({
      data: {
        tenantId,
        instanceName: `st-qrupd-${runId}`,
        webhookSecretHash: hashVerifyToken('segredo-qr'),
        qrEncrypted: encryptSecret('QR_ANTIGO', AUTH_SECRET),
        qrGeneratedAt: new Date(),
        qrCount: 5,
        state: 'CONNECTING',
      },
    });

    // Replay/evento fora de ordem (count menor): nada muda.
    await applyEvolutionQrUpdate(row.id, { base64: 'QR_VELHO', count: 4 });
    let current = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(current.qrCount).toBe(5);
    expect(current.qrEncrypted).toBe(row.qrEncrypted);

    // QR novo (count maior): grava ENCRIPTADO e segue aguardando scan.
    await applyEvolutionQrUpdate(row.id, { base64: 'QR_NOVO', count: 6 });
    current = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(current.qrCount).toBe(6);
    expect(current.qrEncrypted).toMatch(/^v1\./);
    expect(current.qrEncrypted).not.toContain('QR_NOVO');
    expect(current.state).toBe('CONNECTING');
  });

  it('sem count (webhook da 2.3.7): dedup pela imagem; imagem nova incrementa o local', async () => {
    const tenantId = await seedTenant('evo-qrnull');
    await seedSubscription(tenantId);
    const row = await prisma.evolutionInstance.create({
      data: {
        tenantId,
        instanceName: `st-qrnull-${runId}`,
        webhookSecretHash: hashVerifyToken('segredo-qrnull'),
        qrEncrypted: encryptSecret('QR_A', AUTH_SECRET),
        qrGeneratedAt: new Date(),
        qrCount: 3,
        state: 'CONNECTING',
      },
    });

    // Mesma imagem, sem count: dedup — nada muda.
    await applyEvolutionQrUpdate(row.id, { base64: 'QR_A', count: null });
    let current = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(current.qrCount).toBe(3);
    expect(current.qrEncrypted).toBe(row.qrEncrypted);

    // Imagem diferente, sem count: grava com o contador local incrementado.
    await applyEvolutionQrUpdate(row.id, { base64: 'QR_B', count: null });
    current = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(current.qrCount).toBe(4);
    expect(current.qrEncrypted).toMatch(/^v1\./);
    expect(current.qrEncrypted).not.toContain('QR_B');
    expect(decryptSecret(current.qrEncrypted!, AUTH_SECRET)).toBe('QR_B');
  });
});

describe('autenticação do webhook', () => {
  it('o HASH do segredo é a credencial: certo → instância; errado/ausente → null', async () => {
    const tenantId = await seedTenant('evo-secret');
    await seedSubscription(tenantId);
    const created = await prisma.evolutionInstance.create({
      data: {
        tenantId,
        instanceName: `st-secret-${runId}`,
        webhookSecretHash: hashVerifyToken('segredo-real'),
        state: 'CONNECTED',
      },
    });

    const found = await getEvolutionInstanceForWebhook('segredo-real');
    expect(found).toEqual({
      id: created.id,
      tenantId,
      instanceName: created.instanceName,
      state: 'CONNECTED',
    });
    expect(await getEvolutionInstanceForWebhook('segredo-forjado')).toBeNull();
    expect(await getEvolutionInstanceForWebhook(null)).toBeNull();
    expect(await getEvolutionInstanceForWebhook('')).toBeNull();
  });
});

describe('disconnect e delete', () => {
  it('disconnect: logout remoto + limpa número/QR locais; 404 do logout ainda desconecta', async () => {
    stubEvolution();
    const tenantId = await seedTenant('evo-disc');
    await seedSubscription(tenantId);
    await connectEvolutionInstance(tenantId);
    const row = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    await applyEvolutionConnectionUpdate(row.id, {
      state: 'CONNECTED',
      remoteJid: '5511999990000',
    });

    expect(await disconnectEvolutionInstance(tenantId)).toBe(true);
    expect(fetchCalls('/instance/logout/')).toBe(1);

    const current = await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } });
    expect(current.state).toBe('DISCONNECTED');
    expect(current.phone).toBeNull();
    expect(current.remoteJid).toBeNull();
    expect(current.qrEncrypted).toBeNull();

    // Logout que devolve 404 (já deslogada): tolerado, segue desconectando.
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ response: { message: ['Not found'] } }, 404)),
    );
    expect(await disconnectEvolutionInstance(tenantId)).toBe(true);
    expect((await prisma.evolutionInstance.findUniqueOrThrow({ where: { tenantId } })).state).toBe(
      'DISCONNECTED',
    );
  });

  it('delete: apaga remoto best-effort e a linha local SEMPRE (mesmo com Evolution fora)', async () => {
    const tenantId = await seedTenant('evo-del');
    await seedSubscription(tenantId);
    const created = await prisma.evolutionInstance.create({
      data: {
        tenantId,
        instanceName: `st-del-${runId}`,
        webhookSecretHash: hashVerifyToken('segredo-del'),
        state: 'CONNECTED',
        phone: '5511999990000',
      },
    });

    stubEvolution();
    expect(await deleteEvolutionInstance(tenantId)).toBe(1);
    expect(fetchCalls('/instance/delete/')).toBe(1);
    expect(await prisma.evolutionInstance.findUnique({ where: { id: created.id } })).toBeNull();

    // Remoto 500: a exclusão local NÃO fica presa ao provedor.
    const again = await prisma.evolutionInstance.create({
      data: {
        tenantId,
        instanceName: `st-del2-${runId}`,
        webhookSecretHash: hashVerifyToken('segredo-del2'),
        state: 'CONNECTED',
      },
    });
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({}, 500)),
    );
    expect(await deleteEvolutionInstance(tenantId)).toBe(1);
    expect(await prisma.evolutionInstance.findUnique({ where: { id: again.id } })).toBeNull();

    expect(await deleteEvolutionInstance(tenantId)).toBe(0); // nada mais a apagar
  });
});
