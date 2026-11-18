/**
 * Integração do envio real de follow-up (nov/2026): Postgres REAL, Graph
 * SEMPRE mockado (nunca graph.facebook.com) e `now` injetado — a janela de
 * 24h é provada com mensagens INBOUND sintéticas. Cobre: happy path (texto
 * com OUTBOUND persistido + decisão EXECUTED), gates WAITING honestos
 * (sem conexão, fora da janela), opt-out, telefone inválido, 131050
 * (opt-out nativo), fallback #131030 entre conexões, claim/skip e
 * failFollowUpExhausted.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import { failFollowUpExhausted, processFollowUp } from '@/lib/commercial/follow-up-send';
import { isWhatsAppOptedOut, registerWhatsAppOptOut } from '@/lib/whatsapp/marketing-opt-out';
import { encryptSecret } from '@/lib/whatsapp/crypto';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';

const runId = randomUUID().slice(0, 8);
const NOW = new Date('2026-11-18T15:00:00Z');
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const tenantIds: string[] = [];
let starterPlanId = '';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Stub de fetch: rota decide por URL — nenhuma chamada escapa para APIs reais. */
function stubGraph(route: (url: string, body: Record<string, unknown>) => Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    return route(url, body);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function seedTenant(suffix: string) {
  const tenant = await prisma.tenant.create({
    data: { slug: `fusend-${suffix}-${runId}`, name: 'FollowUp Send', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  await prisma.subscription.create({
    data: { tenantId: tenant.id, status: 'ACTIVE', planId: starterPlanId },
  });
  return tenant.id;
}

async function addConnection(tenantId: string, suffix: string) {
  return prisma.whatsAppConnection.create({
    data: {
      tenantId,
      phoneNumberId: `pn-${suffix}-${runId}`,
      businessAccountId: `waba-${suffix}-${runId}`,
      // Token REAL encriptado com o AUTH_SECRET do ambiente (padrão do
      // teste de campanhas) — o decrypt do envio precisa funcionar de fato.
      accessTokenEncrypted: encryptSecret('fake-access-token', AUTH_SECRET),
      verifyTokenHash: 'hash',
      status: 'ACTIVE',
      phone: `55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
    },
  });
}

async function seedFollowUp(
  tenantId: string,
  opts: {
    suffix: string;
    phone: string;
    status?: 'DRAFT' | 'APPROVED' | 'SENDING' | 'SENT' | 'FAILED';
    inboundAgeMs?: number;
    templateName?: string;
  },
) {
  const contact = await prisma.contact.create({
    data: { tenantId, name: `Contato ${opts.suffix}`, phone: opts.phone },
  });
  const conversation = await prisma.conversation.create({
    data: { tenantId, contactId: contact.id, status: 'OPEN' },
  });
  if (opts.inboundAgeMs !== undefined) {
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        direction: 'INBOUND',
        body: 'quanto custa?',
        createdAt: new Date(NOW.getTime() - opts.inboundAgeMs),
      },
    });
  }
  const followUp = await prisma.followUp.create({
    data: {
      tenantId,
      contactId: contact.id,
      strategy: 'retomar orçamento',
      message: 'Oi! Viu o orçamento que te enviei? Quer confirmar?',
      status: opts.status ?? 'APPROVED',
      scheduledFor: NOW,
      templateName: opts.templateName ?? null,
      templateLanguage: opts.templateName ? 'pt_BR' : null,
    },
  });
  return { followUpId: followUp.id, contactId: contact.id, conversationId: conversation.id };
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await closeRealtimePublisher();
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('processFollowUp', () => {
  it('happy path: envia texto, persiste OUTBOUND com âncora e marca EXECUTED', async () => {
    const tenantId = await seedTenant('happy');
    await addConnection(tenantId, 'c1');
    const { followUpId, conversationId } = await seedFollowUp(tenantId, {
      suffix: 'f1',
      phone: '5511900000010',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });
    await prisma.aiDecision.create({
      data: {
        tenantId,
        agent: 'COMMERCIAL',
        kind: 'follow_up_proposed',
        summary: 'x',
        status: 'APPROVED',
        followUps: { connect: { id: followUpId } },
      },
    });

    const sent = stubGraph((url) => {
      if (url.includes('/messages')) {
        return jsonResponse({ messages: [{ id: 'wamid.fake-sent' }] });
      }
      return jsonResponse({ data: [] });
    });

    const result = await processFollowUp(followUpId, { now: NOW });
    expect(result.status).toBe('SENT');
    expect(sent).toHaveBeenCalledTimes(1);

    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.status).toBe('SENT');
    expect(followUp.messageId).toBe('wamid.fake-sent');
    expect(followUp.sentAt).not.toBeNull();

    const message = await prisma.message.findFirst({
      where: { conversationId, direction: 'OUTBOUND' },
    });
    expect(message).not.toBeNull();
    expect(message?.externalId).toBe('wamid.fake-sent');

    const decision = await prisma.aiDecision.findFirst({ where: { tenantId } });
    expect(decision?.status).toBe('EXECUTED');
  });

  it('fora da janela de 24h: WAITING com FORA_DA_JANELA_24H (sem falhar o job)', async () => {
    const tenantId = await seedTenant('window');
    await addConnection(tenantId, 'c2');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f2',
      phone: '5511900000011',
      inboundAgeMs: 25 * 60 * 60 * 1000,
    });

    const result = await processFollowUp(followUpId, { now: NOW });
    expect(result.status).toBe('WAITING');

    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.status).toBe('APPROVED');
    expect(followUp.statusError).toBe('FORA_DA_JANELA_24H');
  });

  it('sem conexão ativa: WAITING com SEM_CONEXAO_ATIVA', async () => {
    const tenantId = await seedTenant('noconn');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f3',
      phone: '5511900000012',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });

    const result = await processFollowUp(followUpId, { now: NOW });
    expect(result.status).toBe('WAITING');
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.status).toBe('APPROVED');
    expect(followUp.statusError).toBe('SEM_CONEXAO_ATIVA');
  });

  it('telefone inválido: FAILED TELEFONE_INVALIDO (veredicto terminal)', async () => {
    const tenantId = await seedTenant('badphone');
    await addConnection(tenantId, 'c3');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f4',
      phone: '12345',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });

    const result = await processFollowUp(followUpId, { now: NOW });
    expect(result.status).toBe('WAITING');
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.status).toBe('FAILED');
    expect(followUp.statusError).toBe('TELEFONE_INVALIDO');
  });

  it('opt-out local: FAILED OPTED_OUT sem chamar o Graph', async () => {
    const tenantId = await seedTenant('localopt');
    await addConnection(tenantId, 'c4');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f5',
      phone: '5511900000013',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });
    await registerWhatsAppOptOut(tenantId, '5511900000013');

    const sent = stubGraph(() => jsonResponse({ data: [] }));
    const result = await processFollowUp(followUpId, { now: NOW });
    expect(result.status).toBe('WAITING');
    expect(sent).not.toHaveBeenCalled();

    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.status).toBe('FAILED');
    expect(followUp.statusError).toBe('OPTED_OUT');
  });

  it('131050 da Meta: registra opt-out nativo e marca OPTED_OUT', async () => {
    const tenantId = await seedTenant('metaopt');
    await addConnection(tenantId, 'c5');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f6',
      phone: '5511900000014',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });

    stubGraph((url) => {
      if (url.includes('/messages')) {
        return jsonResponse(
          {
            error: {
              message: '(#131050) Re-engagement message',
              type: 'OAuthException',
              code: 131050,
            },
          },
          400,
        );
      }
      return jsonResponse({ data: [] });
    });

    const result = await processFollowUp(followUpId, { now: NOW });
    expect(result.status).toBe('WAITING');
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.status).toBe('FAILED');
    expect(followUp.statusError).toBe('OPTED_OUT');
    expect(await isWhatsAppOptedOut(tenantId, '5511900000014')).toBe(true);
  });

  it('#131030 na primeira conexão cai para a SEGUNDA (lista de permitidos por número)', async () => {
    const tenantId = await seedTenant('fallback');
    const connectionA = await addConnection(tenantId, 'c6a');
    const connectionB = await addConnection(tenantId, 'c6b');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f7',
      phone: '5511900000015',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });

    stubGraph((url) => {
      if (url.includes(connectionA.phoneNumberId)) {
        return jsonResponse(
          {
            error: {
              message: '(#131030) Recipient not in allowed list',
              type: 'OAuthException',
              code: 131030,
            },
          },
          400,
        );
      }
      if (url.includes(connectionB.phoneNumberId) && url.includes('/messages')) {
        return jsonResponse({ messages: [{ id: 'wamid.fake-second' }] });
      }
      return jsonResponse({ data: [] });
    });

    const result = await processFollowUp(followUpId, { now: NOW });
    expect(result.status).toBe('SENT');
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.messageId).toBe('wamid.fake-second');
  });

  it('claim atômico: status já SENT → SKIPPED (nunca reenvia)', async () => {
    const tenantId = await seedTenant('claim');
    await addConnection(tenantId, 'c7');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f8',
      phone: '5511900000016',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });
    await prisma.followUp.update({ where: { id: followUpId }, data: { status: 'SENT' } });

    const result = await processFollowUp(followUpId, { now: NOW });
    expect(result.status).toBe('SKIPPED');
  });

  it('erro de infra (5xx) relança para retry BullMQ', async () => {
    const tenantId = await seedTenant('infra');
    await addConnection(tenantId, 'c8');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f9',
      phone: '5511900000017',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });

    stubGraph(() => jsonResponse({ error: { message: 'Server Error' } }, 500));
    await expect(processFollowUp(followUpId, { now: NOW })).rejects.toThrow();

    // Claim mantém SENDING — o retry do MESMO job retoma (checkpoint).
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.status).toBe('SENDING');
  });

  it('failFollowUpExhausted: tentativas esgotadas viram FAILED FALHA_INTERNA', async () => {
    const tenantId = await seedTenant('exhausted');
    const { followUpId } = await seedFollowUp(tenantId, {
      suffix: 'f10',
      phone: '5511900000018',
      inboundAgeMs: 2 * 60 * 60 * 1000,
    });
    await prisma.followUp.update({ where: { id: followUpId }, data: { status: 'SENDING' } });

    await failFollowUpExhausted(followUpId);
    const followUp = await prisma.followUp.findUniqueOrThrow({ where: { id: followUpId } });
    expect(followUp.status).toBe('FAILED');
    expect(followUp.statusError).toBe('FALHA_INTERNA');
  });
});
