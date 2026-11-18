/**
 * Rota GET /api/painel/conversas/[id]/stream (tempo real): banco e Redis
 * REAIS (globalSetup exige os dois), sem rede — a rota devolve o
 * ReadableStream e o teste lê os frames diretamente. 401/404 chegam em
 * FORMATO SSE com evento terminal (o EventSource não expõe status HTTP);
 * o stream filtra eventos de outras conversas do tenant e passa
 * tenant-wide (statuses ✓✓); o abort do client encerra a assinatura.
 *
 * Janela de frame de 5s: o frame chega em ms, mas com a suíte INTEIRA
 * rodando em paralelo numa máquina de 4 núcleos (1550+ testes), o loop
 * de eventos do processo de teste pode ser adiado além de 2s — a janela
 * só absorve atraso de scheduler, nunca muda o que é provado.
 *
 * Projeto `integration` do Vitest.
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { prisma } from '@smartatende/database';
import { GET } from '@/app/api/painel/conversas/[id]/stream/route';
import { tenantEventsChannel } from '@/lib/whatsapp/realtime';

const runId = randomUUID().slice(0, 8);

let tenantAId = '';
let tenantBId = '';
let conversationId = '';
let otherConversationId = '';
let conversationDeletedId = '';
let otherTenantConversationId = '';

let publisher: Redis;

function sessionFixture(tenantId: string) {
  return {
    id: `user-${runId}`,
    name: 'User Teste',
    email: `stream-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `stream-${runId}`,
      name: 'Stream Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

/**
 * Coleta frames SSE (`\n\n` = fim de frame) com timeout POR ESPERA: um
 * pump sequencial empilha frames e resolve os waiters — timeout devolve
 * null SEM perder dados nem deixar read() pendurado.
 */
function createFrameCollector(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let streamDone = false;
  const queue: string[] = [];
  const waiters: Array<(frame: string | null) => void> = [];

  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const waiter = waiters.shift();
          if (waiter) waiter(frame);
          else queue.push(frame);
        }
      }
    } catch {
      // stream cancelado pelo teste
    } finally {
      streamDone = true;
      for (const waiter of waiters) waiter(null);
    }
  })();

  return {
    nextFrame(timeoutMs: number): Promise<string | null> {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      if (streamDone) return Promise.resolve(null);
      return new Promise((resolve) => {
        const waiter = (frame: string | null) => {
          clearTimeout(timer);
          resolve(frame);
        };
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index !== -1) waiters.splice(index, 1);
          resolve(null);
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    cancel: () => reader.cancel(),
  };
}

beforeAll(async () => {
  const url = process.env.REDIS_URL;
  if (!url) throw new Error('REDIS_URL ausente — rode `npm run docker:up` antes dos testes.');
  publisher = new Redis(url, { maxRetriesPerRequest: null });

  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const [tenantA, tenantB] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `stream-a-${runId}`, name: 'Stream Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `stream-b-${runId}`, name: 'Stream Tenant B', planId: starter.id },
    }),
  ]);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;

  const contact = await prisma.contact.create({
    data: { tenantId: tenantAId, name: 'Cliente Stream', phone: '5511900000007', type: 'LEAD' },
  });

  const [conversation, other, deleted, otherTenant] = await Promise.all([
    prisma.conversation.create({
      data: { tenantId: tenantAId, contactId: contact.id, status: 'OPEN' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantAId, contactId: contact.id, status: 'OPEN' },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantAId, contactId: contact.id, status: 'OPEN', deletedAt: new Date() },
    }),
    prisma.conversation.create({
      data: { tenantId: tenantBId, contactId: contact.id, status: 'OPEN' },
    }),
  ]);
  conversationId = conversation.id;
  otherConversationId = other.id;
  conversationDeletedId = deleted.id;
  otherTenantConversationId = otherTenant.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
  await prisma.$disconnect();
  await publisher.quit();
});

function getRequest(conversationId: string, signal?: AbortSignal): Request {
  return new Request(
    `http://localhost/api/painel/conversas/${conversationId}/stream`,
    signal ? { signal } : undefined,
  );
}

describe('GET /api/painel/conversas/[id]/stream', () => {
  it('sem sessão → 401 em formato SSE com evento terminal (expired)', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    const response = await GET(getRequest(conversationId), {
      params: Promise.resolve({ id: conversationId }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const body = await response.text();
    expect(body).toContain('event: expired');
    expect(body).toContain('retry: 60000');
  });

  it('id não-UUID → 400', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const response = await GET(getRequest('abc'), { params: Promise.resolve({ id: 'abc' }) });

    expect(response.status).toBe(400);
  });

  it('conversa de OUTRO tenant → 404 SSE gone (anti-IDOR)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const response = await GET(getRequest(otherTenantConversationId), {
      params: Promise.resolve({ id: otherTenantConversationId }),
    });

    expect(response.status).toBe(404);
    expect(await response.text()).toContain('event: gone');
  });

  it('conversa deletada → 404 SSE gone (o client fecha o stream)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const response = await GET(getRequest(conversationDeletedId), {
      params: Promise.resolve({ id: conversationDeletedId }),
    });

    expect(response.status).toBe(404);
    expect(await response.text()).toContain('event: gone');
  });

  it('entrega frames da conversa certa e tenant-wide; FILTRA outras conversas', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const controller = new AbortController();
    const response = await GET(getRequest(conversationId, controller.signal), {
      params: Promise.resolve({ id: conversationId }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('x-accel-buffering')).toBe('no');

    const frames = createFrameCollector(response);
    const channel = tenantEventsChannel(tenantAId);

    // Primeiro chunk IMEDIATO (contrato do EventSource): abre a conexão
    // na hora em vez de esperar o 1º heartbeat de 25s.
    expect(await frames.nextFrame(5000)).toContain('conectado');

    // Outra conversa do MESMO tenant: filtrada pela rota.
    await publisher.publish(
      channel,
      JSON.stringify({ type: 'message', conversationId: otherConversationId }),
    );
    expect(await frames.nextFrame(400)).toBeNull();

    // Conversa certa: chega.
    await publisher.publish(
      channel,
      JSON.stringify({ type: 'message', conversationId: conversationId }),
    );
    const messageFrame = await frames.nextFrame(5000);
    expect(messageFrame).toContain(`"conversationId":"${conversationId}"`);
    expect(messageFrame).toContain('"type":"message"');

    // Tenant-wide (statuses ✓✓): passa sempre.
    await publisher.publish(channel, JSON.stringify({ type: 'status' }));
    const statusFrame = await frames.nextFrame(5000);
    expect(statusFrame).toContain('"type":"status"');

    controller.abort();
    await frames.cancel();
  });

  it('abort do client encerra a assinatura — publish posterior não chega', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const controller = new AbortController();
    const response = await GET(getRequest(conversationId, controller.signal), {
      params: Promise.resolve({ id: conversationId }),
    });

    expect(response.status).toBe(200);
    const frames = createFrameCollector(response);
    const channel = tenantEventsChannel(tenantAId);

    // Primeiro chunk imediato chega antes de qualquer publish.
    expect(await frames.nextFrame(5000)).toContain('conectado');

    // Sanidade: com o stream vivo, o evento chega.
    await publisher.publish(
      channel,
      JSON.stringify({ type: 'message', conversationId: conversationId }),
    );
    expect(await frames.nextFrame(5000)).not.toBeNull();

    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 50)); // cleanup do abort roda

    await publisher.publish(
      channel,
      JSON.stringify({ type: 'message', conversationId: conversationId }),
    );
    expect(await frames.nextFrame(500)).toBeNull();

    await frames.cancel();
  });
});
