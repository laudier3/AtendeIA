// ─── State CSRF genérico de OAuth ─────────────────────────────────
// Extraído do fluxo "Entrar com Facebook" (lib/whatsapp/oauth.ts) para
// ser REUTILIZADO pelo login com Google: AES-GCM com AUTH_SECRET
// (não forjável) + expiração curta + nonce. O payload opcional carrega
// dados próprios do fluxo (ex.: mode 'login' | 'link' + userId) — nada
// sensível que o provedor já não veria na ida e volta.
// Sem server-only/next/*: testável como unidade pura.

import { randomBytes } from 'node:crypto';

import { decryptSecret, encryptSecret } from '@/lib/whatsapp/crypto';

/** Validade padrão do state (minutos de tolerância no dialog do provedor). */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;

/**
 * Cria o state: payload do chamador + exp + nonce, tudo AES-GCM.
 * `now` injetável para teste. Replay dentro da validade é aceito (o code
 * é single-use no provedor e o resultado fica amarrado à sessão).
 */
export function createOAuthState(
  authSecret: string,
  data: Record<string, unknown> = {},
  ttlMs = OAUTH_STATE_TTL_MS,
  now = Date.now(),
): string {
  const nonce = randomBytes(9).toString('base64url');
  return encryptSecret(JSON.stringify({ ...data, exp: now + ttlMs, nonce }), authSecret);
}

/** Tipo devolvido pelo verify — inclui os campos de controle do state. */
export type VerifiedOAuthState = {
  exp: number;
  nonce: string;
} & Record<string, unknown>;

/**
 * Falha-fechada: qualquer problema (tamper, expirado, malformado) → null.
 * Os campos de controle (`exp`/`nonce`) são SEMPRE validados — dados do
 * payload não podem sobrepô-los.
 */
export function verifyOAuthState(
  encoded: string,
  authSecret: string,
  now = Date.now(),
): VerifiedOAuthState | null {
  const plain = decryptSecret(encoded, authSecret);
  if (plain === null) return null;
  try {
    const payload = JSON.parse(plain) as Record<string, unknown>;
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null;
    if (typeof payload.nonce !== 'string') return null;
    return { ...payload, exp: payload.exp, nonce: payload.nonce };
  } catch {
    return null;
  }
}
