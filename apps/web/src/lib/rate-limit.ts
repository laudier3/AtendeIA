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
} from './rate-limit-core';

export { AUTH_MAX_FAILURES, AUTH_WINDOW_SECONDS, AuthRateLimitError };

/**
 * Rate limit de autenticação no Redis (spec §30): 5 falhas por 15 min,
 * por e-mail e por IP, com chaves separadas para login e registro.
 *
 * Falha FECHADA: se o Redis estiver indisponível, o fluxo é bloqueado
 * com erro amigável — proteção não pode degradar silenciosamente.
 */

const UNAVAILABLE_MESSAGE =
  'Serviço de autenticação indisponível no momento. Tente novamente em instantes.';

let connection: Redis | null = null;

function getConnection(): Redis {
  const url = process.env.REDIS_URL;
  if (!url) throw new AuthRateLimitError(UNAVAILABLE_MESSAGE);
  connection ??= createRedisConnection(url);
  return connection;
}

/** Bloqueia se e-mail OU IP já estouraram o limite (falha fechada). */
export async function checkAuthRateLimit(
  scope: RateLimitScope,
  email: string,
  ip: string,
): Promise<void> {
  try {
    await checkRateLimit(getConnection(), authRateLimitKeys(scope, email, ip));
  } catch (error) {
    if (error instanceof AuthRateLimitError) throw error;
    console.error('[rate-limit] Redis indisponível na checagem:', error);
    throw new AuthRateLimitError(UNAVAILABLE_MESSAGE);
  }
}

/** Registra uma tentativa falha (nunca derruba o fluxo de login). */
export async function recordAuthFailure(
  scope: RateLimitScope,
  email: string,
  ip: string,
): Promise<void> {
  try {
    await recordRateLimitFailure(getConnection(), authRateLimitKeys(scope, email, ip));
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
    await resetRateLimit(getConnection(), authRateLimitKeys(scope, email, ip));
  } catch (error) {
    console.error('[rate-limit] falha ao limpar contadores:', error);
  }
}
