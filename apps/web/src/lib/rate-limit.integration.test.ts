/**
 * Rate limit de autenticação contra o Redis REAL do compose (spec §30):
 * 5 falhas por 15 min, janela por e-mail e por IP, reset no sucesso.
 * Nada é mockado — o globalSetup falha com mensagem clara se o Redis
 * estiver fora do ar.
 */
import { createHash, randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTH_MAX_FAILURES,
  AuthRateLimitError,
  authRateLimitKeys,
  checkRateLimit,
  recordRateLimitFailure,
  resetRateLimit,
} from './rate-limit-core';

const runId = randomUUID().slice(0, 8);
const email = `${runId}@teste.smartatende.local`;
const ip = `10.0.0.${(parseInt(randomUUID().slice(0, 2), 16) % 250) + 1}`;

let redis: Redis;

beforeAll(() => {
  const url = process.env.REDIS_URL;
  if (!url) throw new Error('REDIS_URL ausente — rode `npm run docker:up` antes dos testes.');
  redis = new Redis(url, { maxRetriesPerRequest: null });
});

afterAll(async () => {
  const keys = authRateLimitKeys('login', email, ip);
  await redis.del(...keys);
  await redis.quit();
});

describe('rate limit de login (Redis real)', () => {
  it('permite 5 tentativas falhas e bloqueia a sexta (fluxo da action)', async () => {
    const keys = authRateLimitKeys('login', email, ip);

    // Fluxo real do loginAction: checa → falha → registra.
    for (let i = 0; i < AUTH_MAX_FAILURES; i++) {
      await expect(checkRateLimit(redis, keys)).resolves.toBeUndefined();
      await recordRateLimitFailure(redis, keys);
    }

    // A sexta tentativa é bloqueada antes mesmo de autenticar.
    await expect(checkRateLimit(redis, keys)).rejects.toBeInstanceOf(AuthRateLimitError);
  });

  it('bloqueia pelo e-mail mesmo com IP diferente (e vice-versa)', async () => {
    const emailOnly = authRateLimitKeys('login', email, '10.255.255.254');
    await expect(checkRateLimit(redis, emailOnly)).rejects.toBeInstanceOf(AuthRateLimitError);

    const ipOnly = authRateLimitKeys('login', `outro-${runId}@teste.smartatende.local`, ip);
    await expect(checkRateLimit(redis, ipOnly)).rejects.toBeInstanceOf(AuthRateLimitError);
  });

  it('reset limpa a janela após sucesso', async () => {
    const keys = authRateLimitKeys('login', email, ip);
    await resetRateLimit(redis, keys);
    await expect(checkRateLimit(redis, keys)).resolves.toBeUndefined();
  });

  it('escopos de login e registro têm janelas separadas', async () => {
    const loginKeys = authRateLimitKeys('login', email, ip);
    const registerKeys = authRateLimitKeys('register', email, ip);

    for (let i = 0; i < AUTH_MAX_FAILURES; i++) {
      await recordRateLimitFailure(redis, registerKeys);
    }
    await expect(checkRateLimit(redis, registerKeys)).rejects.toBeInstanceOf(AuthRateLimitError);
    await expect(checkRateLimit(redis, loginKeys)).resolves.toBeUndefined();

    await resetRateLimit(redis, registerKeys);
  });

  it('chaves não expõem o e-mail em texto puro', () => {
    const digest = createHash('sha256').update(email).digest('hex');
    const keys = authRateLimitKeys('login', email, ip);
    expect(keys[0]).toBe(`ratelimit:login:email:${digest}`);
    expect(keys[0]).not.toContain(email);
  });
});
