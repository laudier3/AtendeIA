import { createHash } from 'node:crypto';

/**
 * Núcleo do rate limit de autenticação (spec §30) — SEM dependência de
 * `server-only` nem de ioredis, para poder ser testado em integração
 * com o Redis real. O wrapper em `rate-limit.ts` injeta a conexão.
 */

export const AUTH_MAX_FAILURES = 5;
export const AUTH_WINDOW_SECONDS = 15 * 60;

export class AuthRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthRateLimitError';
  }
}

export type RateLimitScope = 'login' | 'register';

/** Operações mínimas do Redis que o núcleo usa (ioredis satisfaz). */
export interface RateLimitStore {
  mget(...keys: string[]): Promise<(string | null)[]>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  del(...keys: string[]): Promise<number>;
}

export function authRateLimitKeys(scope: RateLimitScope, email: string, ip: string): string[] {
  const digest = createHash('sha256').update(email).digest('hex');
  return [`ratelimit:${scope}:email:${digest}`, `ratelimit:${scope}:ip:${ip}`];
}

/**
 * Lança AuthRateLimitError se algum contador já estourou o limite.
 * Erros de TRANSPORTE são tratados pelo chamador (rate-limit.ts), que
 * degrada para o store em memória mantendo a proteção.
 */
export async function checkRateLimit(store: RateLimitStore, keys: string[]): Promise<void> {
  const values = await store.mget(...keys);
  const counts = values.map((value) => (value === null ? 0 : Number(value)));
  if (counts.some((count) => count >= AUTH_MAX_FAILURES)) {
    throw new AuthRateLimitError('Muitas tentativas. Aguarde 15 minutos e tente novamente.');
  }
}

/** Incrementa todos os contadores com TTL (janela fixa). */
export async function recordRateLimitFailure(store: RateLimitStore, keys: string[]): Promise<void> {
  for (const key of keys) {
    await store.incr(key);
    await store.expire(key, AUTH_WINDOW_SECONDS);
  }
}

/** Zera os contadores após autenticação bem-sucedida. */
export async function resetRateLimit(store: RateLimitStore, keys: string[]): Promise<void> {
  await store.del(...keys);
}
