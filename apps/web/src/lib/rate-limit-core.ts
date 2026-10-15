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

// ─── Rate limits da Fase 8 (e-mails) — spec §30 ──────────────────
// Limites como constantes nomeadas (env-tuning na F11, nunca magic numbers).

export const PASSWORD_RESET_WINDOW_SECONDS = 15 * 60;
export const RESET_TOKEN_WINDOW_SECONDS = 15 * 60;
export const EMAIL_VERIFY_WINDOW_SECONDS = 15 * 60;
export const CAMPAIGN_WINDOW_SECONDS = 60 * 60;

export const EMAIL_RATE_LIMITS = {
  /** Pedidos de recuperação de senha por e-mail/IP na janela. */
  passwordReset: 3,
  /** Reenvios do e-mail de confirmação por e-mail/IP na janela. */
  emailVerify: 3,
  /** Tentativas de uso de um token de reset (anti brute-force, spec §7). */
  resetTokenAttempts: 5,
  /** Disparos de campanha por tenant por hora. */
  campaignsPerHour: 5,
} as const;

/** Chaves de recuperação de senha: e-mail (sha256) + IP. */
export function passwordResetRateLimitKeys(email: string, ip: string): string[] {
  const digest = createHash('sha256').update(email).digest('hex');
  return [`ratelimit:password-reset:email:${digest}`, `ratelimit:password-reset:ip:${ip}`];
}

/** Chaves de reenvio de confirmação de e-mail: e-mail (sha256) + IP. */
export function emailVerifyRateLimitKeys(email: string, ip: string): string[] {
  const digest = createHash('sha256').update(email).digest('hex');
  return [`ratelimit:email-verify:email:${digest}`, `ratelimit:email-verify:ip:${ip}`];
}

/** Chave de tentativas contra um token de reset específico. */
export function resetTokenRateLimitKey(tokenHash: string): string {
  return `ratelimit:reset-token:${tokenHash}`;
}

/** Chave de disparos de campanha do tenant (5/hora). */
export function campaignRateLimitKey(tenantId: string): string {
  return `ratelimit:campaigns:${tenantId}`;
}

// ─── Respostas automáticas do WhatsApp (Fase 4) — spec §30 ────────

/** Respostas automáticas da IA por conexão na janela. */
export const WHATSAPP_REPLY_RATE_LIMIT = 30;
export const WHATSAPP_REPLY_WINDOW_SECONDS = 10 * 60;

/** Chave de respostas automáticas de UMA conexão WhatsApp (30/10min). */
export function whatsappReplyRateLimitKey(connectionId: string): string {
  return `ratelimit:whatsapp-replies:${connectionId}`;
}

/** Chave de respostas automáticas de UMA instância Evolution (30/10min) —
 * mesmo teto da Meta, mas escopo separado (canais independentes). */
export function evolutionReplyRateLimitKey(instanceId: string): string {
  return `ratelimit:evolution-replies:${instanceId}`;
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
