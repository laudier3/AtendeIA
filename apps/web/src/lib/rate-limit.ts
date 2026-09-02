import 'server-only';

import type { Redis } from 'ioredis';
import { createRedisConnection } from './redis';
import {
  AUTH_MAX_FAILURES,
  AUTH_WINDOW_SECONDS,
  AuthRateLimitError,
  authRateLimitKeys,
  checkRateLimit,
  recordRateLimitFailure,
  resetRateLimit,
  type RateLimitScope,
  type RateLimitStore,
} from './rate-limit-core';

export { AUTH_MAX_FAILURES, AUTH_WINDOW_SECONDS, AuthRateLimitError };

/**
 * Rate limit de autenticação (spec §30): 5 falhas por 15 min, por e-mail
 * e por IP, com chaves separadas para login e registro.
 *
 * Falha SUAVE: se o Redis estiver indisponível, o fluxo degrada para um
 * store em memória (por processo) com aviso alto no log — a proteção
 * contra brute force continua existindo (mesma janela/limite) e o
 * cadastro/login não ficam bloqueados por uma dependência fora do ar.
 * Em produção multi-instância o Redis é obrigatório (healthcheck no
 * compose); o fallback protege o caso single-instance e o dev local.
 */

let connection: Redis | null = null;

/** Store em memória (por processo) usado quando o Redis está fora. */
class MemoryRateLimitStore implements RateLimitStore {
  private counters = new Map<string, { count: number; expiresAt: number }>();

  private get(key: string) {
    const entry = this.counters.get(key);
    if (entry && entry.expiresAt > Date.now()) return entry;
    this.counters.delete(key);
    return null;
  }

  async mget(...keys: string[]): Promise<(string | null)[]> {
    return keys.map((key) => {
      const entry = this.get(key);
      return entry ? String(entry.count) : null;
    });
  }

  async incr(key: string): Promise<number> {
    const entry = this.get(key);
    if (entry) {
      entry.count += 1;
      return entry.count;
    }
    this.counters.set(key, { count: 1, expiresAt: Date.now() + AUTH_WINDOW_SECONDS * 1000 });
    return 1;
  }

  async expire(key: string, seconds: number): Promise<number> {
    const entry = this.counters.get(key);
    if (entry) entry.expiresAt = Date.now() + seconds * 1000;
    return 1;
  }

  async del(...keys: string[]): Promise<number> {
    for (const key of keys) this.counters.delete(key);
    return keys.length;
  }
}

const memoryStore = new MemoryRateLimitStore();

/**
 * Executa a operação no Redis e, se a infraestrutura falhar (fora do ar,
 * URL ausente), repete no store em memória. Limite legítimo estourado
 * (AuthRateLimitError) SEMPRE propaga — degradar nunca libera bloqueio.
 */
async function runWithFallback<T>(operation: (store: RateLimitStore) => Promise<T>): Promise<T> {
  const url = process.env.REDIS_URL;
  if (!url) {
    console.warn('[rate-limit] REDIS_URL ausente — rate limit em memória (por processo).');
    return operation(memoryStore);
  }
  connection ??= createRedisConnection(url);
  try {
    return await operation(connection);
  } catch (error) {
    if (error instanceof AuthRateLimitError) throw error;
    if (error instanceof FixedWindowRateLimitError) throw error;
    console.warn(
      '[rate-limit] Redis indisponível — degradando para rate limit em memória (por processo):',
      error,
    );
    return operation(memoryStore);
  }
}

/** Limite de janela fixa estourado (ex.: chat de IA por usuário). */
export class FixedWindowRateLimitError extends Error {
  constructor(limit: number) {
    super(`Limite de ${limit} requisições neste período atingido. Tente novamente em instantes.`);
    this.name = 'FixedWindowRateLimitError';
  }
}

/**
 * Janela fixa genérica (spec §30): 1ª requisição abre a janela, as
 * seguintes contam; acima do limite lança FixedWindowRateLimitError.
 * Degradação para memória NUNCA libera um bloqueio legítimo.
 */
export async function enforceFixedWindowRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  await runWithFallback(async (store) => {
    const count = await store.incr(key);
    if (count === 1) await store.expire(key, windowSeconds);
    if (count > limit) throw new FixedWindowRateLimitError(limit);
  });
}

/** Bloqueia se e-mail OU IP já estouraram o limite. */
export async function checkAuthRateLimit(
  scope: RateLimitScope,
  email: string,
  ip: string,
): Promise<void> {
  await runWithFallback((store) => checkRateLimit(store, authRateLimitKeys(scope, email, ip)));
}

/** Registra uma tentativa falha (nunca derruba o fluxo de login). */
export async function recordAuthFailure(
  scope: RateLimitScope,
  email: string,
  ip: string,
): Promise<void> {
  try {
    await runWithFallback((store) =>
      recordRateLimitFailure(store, authRateLimitKeys(scope, email, ip)),
    );
  } catch (error) {
    console.error('[rate-limit] falha ao registrar tentativa:', error);
  }
}

/** Limpa os contadores após autenticação bem-sucedida. */
export async function resetAuthFailures(
  scope: RateLimitScope,
  email: string,
  ip: string,
): Promise<void> {
  try {
    await runWithFallback((store) => resetRateLimit(store, authRateLimitKeys(scope, email, ip)));
  } catch (error) {
    console.error('[rate-limit] falha ao limpar contadores:', error);
  }
}
