/**
 * Helper de tempo real (SSE + Redis pub/sub) — projeto `unit` (sem
 * Redis): ioredis e config mockados. Contrato: canal por tenant, payload
 * JSON mínimo, conexão publisher fail-fast, publish nunca lança, warn
 * log-once e close limpa o singleton.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const redisMocks = vi.hoisted(() => {
  return { instances: [] as Array<Record<string, ReturnType<typeof vi.fn>>> };
});

vi.mock('ioredis', () => ({
  Redis: vi.fn(function (this: Record<string, ReturnType<typeof vi.fn>>) {
    this.publish = vi.fn().mockResolvedValue(1);
    this.on = vi.fn();
    this.disconnect = vi.fn();
    redisMocks.instances.push(this);
    return this;
  }),
}));

vi.mock('@smartatende/config', () => ({
  getEnv: () => ({ REDIS_URL: 'redis://teste:6379' }),
}));

import { Redis } from 'ioredis';
import {
  closeRealtimePublisher,
  createRealtimeSubscriber,
  publishConversationEvent,
  tenantEventsChannel,
} from '@/lib/whatsapp/realtime';

const RedisMock = vi.mocked(Redis);

beforeEach(() => {
  // O publisher é um singleton do módulo: zera entre testes para cada um
  // ver uma conexão NOVA na lista de instâncias mockadas.
  closeRealtimePublisher();
  redisMocks.instances.length = 0;
  RedisMock.mockClear();
  vi.restoreAllMocks();
});

describe('tenantEventsChannel', () => {
  it('cada tenant tem o seu canal', () => {
    expect(tenantEventsChannel('t-1')).toBe('realtime:tenant:t-1');
  });
});

describe('publishConversationEvent', () => {
  it('publica no canal do tenant com payload mínimo', async () => {
    await publishConversationEvent({ tenantId: 't-1', conversationId: 'c-1', type: 'message' });

    expect(redisMocks.instances).toHaveLength(1);
    expect(redisMocks.instances[0]!.publish).toHaveBeenCalledWith(
      'realtime:tenant:t-1',
      JSON.stringify({ type: 'message', conversationId: 'c-1' }),
    );
  });

  it('evento tenant-wide (statuses ✓✓) vai sem conversationId', async () => {
    await publishConversationEvent({ tenantId: 't-1', type: 'status' });

    expect(redisMocks.instances[0]!.publish).toHaveBeenCalledWith(
      'realtime:tenant:t-1',
      JSON.stringify({ type: 'status' }),
    );
  });

  it('conexão do publisher é fail-fast (sem offline queue)', async () => {
    await publishConversationEvent({ tenantId: 't-1', type: 'status' });

    expect(RedisMock).toHaveBeenCalledWith('redis://teste:6379', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
  });

  it('erro do Redis vira warn log-once e NUNCA lança', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await publishConversationEvent({ tenantId: 't-1', type: 'status' });
    const failingPublish = redisMocks.instances[0]!.publish!;
    failingPublish.mockRejectedValueOnce(new Error('Stream is not writeable'));
    failingPublish.mockRejectedValueOnce(new Error('Stream is not writeable'));

    await expect(
      publishConversationEvent({ tenantId: 't-1', type: 'status' }),
    ).resolves.toBeUndefined();
    await expect(
      publishConversationEvent({ tenantId: 't-1', type: 'status' }),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1); // mesma mensagem: uma vez só
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Stream is not writeable'));
  });

  it('closeRealtimePublisher limpa o singleton (próximo publish reconecta)', async () => {
    await publishConversationEvent({ tenantId: 't-1', type: 'status' });
    expect(redisMocks.instances).toHaveLength(1);

    closeRealtimePublisher();
    expect(redisMocks.instances[0]!.disconnect).toHaveBeenCalled();

    await publishConversationEvent({ tenantId: 't-1', type: 'status' });
    expect(redisMocks.instances).toHaveLength(2);
  });
});

describe('createRealtimeSubscriber', () => {
  it('assinante com connectTimeout curto e listener de erro obrigatório', () => {
    const subscriber = createRealtimeSubscriber();

    expect(RedisMock).toHaveBeenCalledWith('redis://teste:6379', { connectTimeout: 2000 });
    expect(subscriber.on).toHaveBeenCalledWith('error', expect.any(Function));
  });
});
