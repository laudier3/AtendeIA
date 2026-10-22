/**
 * Rota GET /api/painel/notifications/stream (SSE do sino): banco e Redis
 * REAIS (globalSetup exige os dois), sem rede — a rota devolve o
 * ReadableStream e o teste lê os frames diretamente. 401 chega em FORMATO
 * SSE com evento terminal (o EventSource não expõe status HTTP); o stream
 * repassa eventos `message` e `notification` do canal do tenant e filtra
 * `status` (✓✓ não muda o sino) e outros tenants; o abort do client
 * encerra a assinatura.
 *
 * Projeto `integration` do Vitest.
 */
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { prisma } from '@smartatende/database';
import { GET } from '@/app/api/painel/notifications/stream/route';
import { tenantEventsChannel } from '@/lib/whatsapp/realtime';

const runId = randomUUID().slice(0, 8);

let tenantAId = '';
let tenantBId = '';

let publisher: Redis;

function sessionFixture(tenantId: string) {
  return {
    id: `user-${runId}`,
    name: 'User Teste',
    email: `notif-stream-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `notif-stream-${runId}`,
      name: 'Stream Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

/**
 * Coleta frames SSE (`\n\n` = fim de frame) com timeout POR ESPERA: um
 * pump sequencial empilha frames e resolve os waiters — timeout devolve
 * null SEM perder dados nem deixar read() pendurado. (Mesmo harness do
 * realtime-stream.integration.test.ts.)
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
      data: { slug: `notif-stream-a-${runId}`, name: 'Stream Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `notif-stream-b-${runId}`, name: 'Stream Tenant B', planId: starter.id },
    }),
  ]);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
  await prisma.$disconnect();
  await publisher.quit();
});

function getRequest(signal?: AbortSignal): Request {
  return new Request(
    'http://localhost/api/painel/notifications/stream',
    signal ? { signal } : undefined,
  );
}

describe('GET /api/painel/notifications/stream', () => {
  it('sem sessão → 401 em formato SSE com evento terminal (expired)', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    const response = await GET(getRequest());

    expect(response.status).toBe(401);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const body = await response.text();
    expect(body).toContain('event: expired');
    expect(body).toContain('retry: 60000');
  });

  it('repassa message e notification do tenant; FILTRA status e outros tenants', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const controller = new AbortController();
    const response = await GET(getRequest(controller.signal));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('x-accel-buffering')).toBe('no');

    const frames = createFrameCollector(response);
    const channel = tenantEventsChannel(tenantAId);

    // Primeiro chunk IMEDIATO (contrato do EventSource): abre a conexão
    // na hora em vez de esperar o 1º heartbeat de 25s.
    expect(await frames.nextFrame(2000)).toContain('conectado');

    // ✓✓ de entrega: filtrado pela rota (não muda o sino).
    await publisher.publish(channel, JSON.stringify({ type: 'status' }));
    expect(await frames.nextFrame(400)).toBeNull();

    // Outro tenant: canal diferente, não chega.
    await publisher.publish(
      tenantEventsChannel(tenantBId),
      JSON.stringify({ type: 'notification' }),
    );
    expect(await frames.nextFrame(400)).toBeNull();

    // Mensagem nova (pode tornar conversa não lida): chega.
    await publisher.publish(channel, JSON.stringify({ type: 'message', conversationId: 'x' }));
    const messageFrame = await frames.nextFrame(2000);
    expect(messageFrame).toContain('"type":"message"');

    // Alteração do sino (marcar lido/agendamento novo): chega.
    await publisher.publish(channel, JSON.stringify({ type: 'notification' }));
    const notificationFrame = await frames.nextFrame(2000);
    expect(notificationFrame).toContain('"type":"notification"');

    // Payload inválido no canal: ignorado, stream continua vivo.
    await publisher.publish(channel, 'não é JSON');
    await publisher.publish(channel, JSON.stringify({ type: 'notification' }));
    expect(await frames.nextFrame(2000)).toContain('"type":"notification"');

    controller.abort();
    await frames.cancel();
  });

  it('abort do client encerra a assinatura — publish posterior não chega', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantAId));
    const controller = new AbortController();
    const response = await GET(getRequest(controller.signal));

    expect(response.status).toBe(200);
    const frames = createFrameCollector(response);
    const channel = tenantEventsChannel(tenantAId);

    // Primeiro chunk imediato chega antes de qualquer publish.
    expect(await frames.nextFrame(2000)).toContain('conectado');

    // Sanidade: com o stream vivo, o evento chega.
    await publisher.publish(channel, JSON.stringify({ type: 'notification' }));
    expect(await frames.nextFrame(2000)).not.toBeNull();

    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 50)); // cleanup do abort roda

    await publisher.publish(channel, JSON.stringify({ type: 'notification' }));
    expect(await frames.nextFrame(500)).toBeNull();

    await frames.cancel();
  });
});
