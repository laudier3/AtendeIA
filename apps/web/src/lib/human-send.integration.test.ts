/**
 * Envio de mensagem pelo HUMANO no painel (Fase 6): rota POST
 * /api/painel/conversas/[id]/messages com banco REAL e o Graph da Meta
 * MOCKADO (nenhum teste encosta na rede). Ordem de segurança: o envio
 * acontece ANTES de persistir — falha do Graph → 502 e NADA é gravado.
 * Sucesso: OUTBOUND persistido + AWAITING_HUMAN → HUMAN_ACTIVE (IA
 * bloqueada 60 min) +
 * evento de tempo real + auditoria. Sem conexão ACTIVE → 409 amigável.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

const graphMock = vi.hoisted(() => ({
  sendWhatsAppTextMessage: vi.fn(),
  WhatsAppGraphApiError: class WhatsAppGraphApiError extends Error {
    readonly status: number;
    constructor(status: number, detail: string) {
      super(detail);
      this.status = status;
    }
  },
}));
vi.mock('@/lib/whatsapp/graph', () => graphMock);

import { prisma } from '@smartatende/database';
import { POST } from '@/app/api/painel/conversas/[id]/messages/route';
import { encryptSecret } from '@/lib/whatsapp/crypto';

const runId = randomUUID().slice(0, 8);
const ORIGINAL_AUTH_SECRET = process.env.AUTH_SECRET;
const AUTH_SECRET = `teste-auth-secret-${runId}-${'x'.repeat(32)}`;

let tenantId = '';
let tenantNoConnectionId = '';
let userId = '';
let conversationId = '';
let awaitingId = '';
let deletedId = '';
let otherTenantId = '';
let otherConversationId = '';
let noPhoneConversationId = '';
let phone = '';
let phoneNumberId = '';
let secondPhoneNumberId = '';
let preferredConversationId = '';

function sessionFixture(tenant: string) {
  return {
    id: userId,
    name: 'User Teste',
    email: `humano-${runId}@teste.local`,
    tenant: {
      id: tenant,
      slug: `humano-${runId}`,
      name: 'Humano Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function postRequest(conversationId: string, body: unknown): Request {
  return new Request(`http://localhost/api/painel/conversas/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function callPost(conversation: string, body: unknown = { body: 'Olá! Como posso ajudar?' }) {
  return POST(postRequest(conversation, body), { params: Promise.resolve({ id: conversation }) });
}

beforeAll(async () => {
  process.env.AUTH_SECRET = AUTH_SECRET;
  phoneNumberId = String(parseInt(runId.slice(0, 8), 16));
  phone = `5511${parseInt(runId.slice(0, 8), 16)}`;

  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const [tenant, noConn] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `humano-${runId}`, name: 'Humano Tenant', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `humano-noconn-${runId}`, name: 'Sem Conexão', planId: starter.id },
    }),
  ]);
  tenantId = tenant.id;
  tenantNoConnectionId = noConn.id;

  const user = await prisma.user.create({
    data: { email: `humano-${runId}@teste.local`, name: 'User Teste' },
  });
  userId = user.id;
  await prisma.userTenant.create({
    data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' },
  });

  await prisma.whatsAppConnection.create({
    data: {
      tenantId: tenant.id,
      phoneNumberId,
      businessAccountId: `ba${runId.slice(0, 6)}`,
      accessTokenEncrypted: encryptSecret('tok-teste', AUTH_SECRET),
      verifyTokenHash: 'hash-qualquer',
      status: 'ACTIVE',
    },
  });

  // Segunda conexão ACTIVE do MESMO tenant, criada DEPOIS (mais nova) —
  // a ordem por createdAt a colocaria por último; a conversa amarrada a
  // ela (connectionId) deve PREFERI-la (o cliente escreveu por esse número).
  secondPhoneNumberId = `${phoneNumberId}2`;
  const secondConn = await prisma.whatsAppConnection.create({
    data: {
      tenantId: tenant.id,
      phoneNumberId: secondPhoneNumberId,
      businessAccountId: `ba${runId.slice(0, 5)}2`,
      accessTokenEncrypted: encryptSecret('tok-teste-2', AUTH_SECRET),
      verifyTokenHash: 'hash-qualquer',
      status: 'ACTIVE',
    },
  });

  const contact = await prisma.contact.create({
    data: { tenantId: tenant.id, name: 'Cliente Humano', phone },
  });
  const awaiting = await prisma.conversation.create({
    data: { tenantId: tenant.id, contactId: contact.id, status: 'AWAITING_HUMAN' },
  });
  awaitingId = awaiting.id;

  const open = await prisma.conversation.create({
    data: { tenantId: tenant.id, contactId: contact.id, status: 'OPEN' },
  });
  conversationId = open.id;

  const deleted = await prisma.conversation.create({
    data: { tenantId: tenant.id, contactId: contact.id, status: 'OPEN', deletedAt: new Date() },
  });
  deletedId = deleted.id;

  const noPhone = await prisma.contact.create({ data: { tenantId: tenant.id, name: 'Sem Fone' } });
  const noPhoneConv = await prisma.conversation.create({
    data: { tenantId: tenant.id, contactId: noPhone.id, status: 'OPEN' },
  });
  noPhoneConversationId = noPhoneConv.id;

  // Conversa amarrada à SEGUNDA conexão (o cliente escreveu por esse
  // número): a resposta do humano deve sair dela, não da mais antiga.
  const preferredConv = await prisma.conversation.create({
    data: {
      tenantId: tenant.id,
      contactId: contact.id,
      status: 'OPEN',
      connectionId: secondConn.id,
    },
  });
  preferredConversationId = preferredConv.id;

  const otherTenant = await prisma.tenant.create({
    data: { slug: `humano-outro-${runId}`, name: 'Outro Tenant', planId: starter.id },
  });
  otherTenantId = otherTenant.id;
  const otherContact = await prisma.contact.create({
    data: {
      tenantId: otherTenant.id,
      name: 'Cliente Alheio',
      phone: `5511${parseInt(runId.slice(4, 8), 16)}`,
    },
  });
  const otherConv = await prisma.conversation.create({
    data: { tenantId: otherTenant.id, contactId: otherContact.id, status: 'OPEN' },
  });
  otherConversationId = otherConv.id;

  // Conversa num tenant SEM conexão ativa (para o 409).
  const noConnContact = await prisma.contact.create({
    data: { tenantId: noConn.id, name: 'Sem Conexão', phone },
  });
  await prisma.conversation.create({
    data: { tenantId: noConn.id, contactId: noConnContact.id, status: 'OPEN' },
  });
});

afterAll(async () => {
  if (ORIGINAL_AUTH_SECRET !== undefined) process.env.AUTH_SECRET = ORIGINAL_AUTH_SECRET;
  else delete process.env.AUTH_SECRET;
  await prisma.tenant.deleteMany({
    where: { id: { in: [tenantId, tenantNoConnectionId, otherTenantId] } },
  });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/painel/conversas/[id]/messages (envio do humano)', () => {
  it('sem sessão → 401', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    expect((await callPost(conversationId)).status).toBe(401);
  });

  it('id não-UUID → 400; corpo inválido → 400', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    expect((await callPost('abc')).status).toBe(400);
    expect((await callPost(conversationId, { body: 'x'.repeat(5000) })).status).toBe(400);
    expect((await callPost(conversationId, { body: '' })).status).toBe(400);
  });

  it('conversa de outro tenant → 404 (anti-IDOR); deletada → 404', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    expect((await callPost(otherConversationId)).status).toBe(404);
    expect((await callPost(deletedId)).status).toBe(404);
  });

  it('contato sem telefone → 400 amigável', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    const response = await callPost(noPhoneConversationId);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain('telefone');
  });

  it('nenhuma conexão ACTIVE → 409 com orientação de conectar', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantNoConnectionId));
    const noConn = await prisma.conversation.findFirstOrThrow({
      where: { tenantId: tenantNoConnectionId },
    });
    const response = await callPost(noConn.id);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain('Integrações');
    expect(graphMock.sendWhatsAppTextMessage).not.toHaveBeenCalled();
  });

  it('falha do Graph → 502 com a mensagem da Meta e NADA persistido', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    graphMock.sendWhatsAppTextMessage.mockRejectedValue(
      new graphMock.WhatsAppGraphApiError(400, 'número não está no WhatsApp'),
    );

    const before = await prisma.message.count({ where: { conversationId: awaitingId } });
    const response = await callPost(awaitingId);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toBe(
      'número não está no WhatsApp',
    );
    expect(await prisma.message.count({ where: { conversationId: awaitingId } })).toBe(before);

    const still = await prisma.conversation.findUniqueOrThrow({ where: { id: awaitingId } });
    expect(still.status).toBe('AWAITING_HUMAN'); // nada mudou
  });

  it('conversa com connectionId envia pela MESMA conexão do cliente (não pela mais antiga)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    graphMock.sendWhatsAppTextMessage.mockResolvedValue({ messageId: 'wamid.teste-456' });

    const response = await callPost(preferredConversationId, { body: 'Resposta do número certo.' });
    expect(response.status).toBe(200);

    // A conversa aponta para a SEGUNDA conexão (mais nova): a ordem por
    // createdAt a deixaria por último — a preferência pelo connectionId
    // é o que manda a resposta pelo token/número corretos.
    expect(graphMock.sendWhatsAppTextMessage).toHaveBeenCalledTimes(1);
    expect(graphMock.sendWhatsAppTextMessage).toHaveBeenCalledWith({
      accessToken: 'tok-teste-2',
      phoneNumberId: secondPhoneNumberId,
      to: phone,
      body: 'Resposta do número certo.',
    });
  });

  it('#131030 na conexão preferida → tenta a PRÓXIMA conexão ACTIVE do tenant', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    graphMock.sendWhatsAppTextMessage
      .mockRejectedValueOnce(
        new graphMock.WhatsAppGraphApiError(
          400,
          'Falha no envio do WhatsApp. ((#131030) Recipient phone number not in allowed list)',
        ),
      )
      .mockResolvedValueOnce({ messageId: 'wamid.teste-789' });

    const response = await callPost(preferredConversationId, { body: 'Fallback de número.' });
    expect(response.status).toBe(200);
    expect(graphMock.sendWhatsAppTextMessage).toHaveBeenCalledTimes(2);
    expect(graphMock.sendWhatsAppTextMessage).toHaveBeenNthCalledWith(2, {
      accessToken: 'tok-teste',
      phoneNumberId,
      to: phone,
      body: 'Fallback de número.',
    });

    const message = await prisma.message.findFirstOrThrow({
      where: { conversationId: preferredConversationId, direction: 'OUTBOUND' },
      orderBy: { createdAt: 'desc' }, // a ÚLTIMA OUTBOUND é a deste envio
    });
    expect(message.externalId).toBe('wamid.teste-789');
  });

  it('#131030 em TODAS as conexões → 502 com a mensagem da Meta e nada persistido', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    graphMock.sendWhatsAppTextMessage.mockRejectedValue(
      new graphMock.WhatsAppGraphApiError(
        400,
        'Falha no envio do WhatsApp. ((#131030) Recipient phone number not in allowed list)',
      ),
    );

    const before = await prisma.message.count({
      where: { conversationId: preferredConversationId },
    });
    const response = await callPost(preferredConversationId);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toContain('#131030');
    expect(graphMock.sendWhatsAppTextMessage).toHaveBeenCalledTimes(2);
    expect(await prisma.message.count({ where: { conversationId: preferredConversationId } })).toBe(
      before,
    );
  });

  it('sucesso: envia com o token decriptado, persiste OUTBOUND e BLOQUEIA a IA (HUMAN_ACTIVE + timestamp)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    graphMock.sendWhatsAppTextMessage.mockResolvedValue({ messageId: 'wamid.teste-123' });

    const response = await callPost(awaitingId, { body: 'Oi Ana! Já anotei seu pedido.' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });

    // Graph recebeu token decriptado, phoneNumberId, telefone do contato e corpo.
    expect(graphMock.sendWhatsAppTextMessage).toHaveBeenCalledWith({
      accessToken: 'tok-teste',
      phoneNumberId,
      to: phone,
      body: 'Oi Ana! Já anotei seu pedido.',
    });

    const message = await prisma.message.findFirstOrThrow({
      where: { conversationId: awaitingId, direction: 'OUTBOUND' },
    });
    expect(message.body).toBe('Oi Ana! Já anotei seu pedido.');
    expect(message.externalId).toBe('wamid.teste-123');

    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: awaitingId } });
    // Resposta humana BLOQUEIA a IA (spec §15/§16): HUMAN_ACTIVE + timestamp
    // dos 60 minutos gravados na mesma transação — nunca OPEN imediato.
    expect(conversation.status).toBe('HUMAN_ACTIVE');
    expect(conversation.lastHumanMessageAt).not.toBeNull();
    expect(conversation.lastMessagePreview).toContain('Já anotei');

    const audit = await prisma.auditLog.findFirstOrThrow({
      // Filtra por conversationId no metadata: a suíte audita OUTROS
      // envios (fallback/num-certo) antes deste.
      where: {
        tenantId,
        action: 'conversation.message_sent',
        metadata: { path: ['conversationId'], equals: awaitingId },
      },
    });
    expect(audit.userId).toBe(userId);
    expect(audit.metadata).toEqual({ conversationId: awaitingId, direction: 'OUTBOUND' });
  });

  it('nova resposta humana RESETA o timestamp dos 60 minutos', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId));
    // Cada envio real ganha um wamid NOVO do Graph — o mesmo id em duas
    // chamadas violaria Message_externalId_key e mascararia o reset.
    graphMock.sendWhatsAppTextMessage
      .mockResolvedValueOnce({ messageId: 'wamid.teste-124' })
      .mockResolvedValueOnce({ messageId: 'wamid.teste-125' });

    await callPost(awaitingId, { body: 'Primeira resposta.' });
    const first = await prisma.conversation.findUniqueOrThrow({
      where: { id: awaitingId },
      select: { status: true, lastHumanMessageAt: true },
    });
    expect(first.status).toBe('HUMAN_ACTIVE');

    // Avança o relógio de brincadeira: a 2ª resposta deve sobrescrever.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await callPost(awaitingId, { body: 'Segunda resposta.' });
    const second = await prisma.conversation.findUniqueOrThrow({
      where: { id: awaitingId },
      select: { status: true, lastHumanMessageAt: true },
    });
    expect(second.status).toBe('HUMAN_ACTIVE');
    expect(second.lastHumanMessageAt!.getTime()).toBeGreaterThan(
      first.lastHumanMessageAt!.getTime(),
    );
  });
});
