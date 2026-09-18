// Criptografia da conexão WhatsApp — lib PURA (sem server-only, sem Next):
// testável em node sem mocks. O access token do tenant é guardado
// encriptado (AES-256-GCM com chave derivada de AUTH_SECRET) e o verify
// token apenas como SHA-256 — nunca em texto puro no banco (spec §6).

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const FORMAT_VERSION = 'v1';
const IV_BYTES = 12; // GCM padrão
const TAG_BYTES = 16;

/** Chave de 32 bytes derivada do AUTH_SECRET (sha256). */
export function deriveEncryptionKey(authSecret: string): Buffer {
  return createHash('sha256').update(authSecret, 'utf8').digest();
}

/**
 * Encripta um secret com AES-256-GCM. Saída `v1:<iv>.<tag>.<ciphertext>`
 * em base64 — o prefixo de versão permite evoluir o formato no futuro.
 */
export function encryptSecret(plain: string, authSecret: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', deriveEncryptionKey(authSecret), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    FORMAT_VERSION,
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    ciphertext.toString('base64'),
  ].join('.');
}

/**
 * Desencripta; retorna `null` para formato inválido, tag adulterada ou
 * chave errada (falha-fechada — nunca lança para o caller).
 */
export function decryptSecret(encoded: string, authSecret: string): string | null {
  try {
    const parts = encoded.split('.');
    if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) return null;
    const iv = Buffer.from(parts[1] ?? '', 'base64');
    const tag = Buffer.from(parts[2] ?? '', 'base64');
    const data = Buffer.from(parts[3] ?? '', 'base64');
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || data.length === 0) return null;

    const decipher = createDecipheriv('aes-256-gcm', deriveEncryptionKey(authSecret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** SHA-256 do verify token — para lookup no webhook sem guardar o token. */
export function hashVerifyToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Verify token do webhook COMPARTILHADO (Fase 9) — derivado
 * deterministicamente do AUTH_SECRET (HMAC com label fixo): nunca fica em
 * banco nem em env própria; o servidor e a config do app na Meta usam o
 * mesmo valor. Rotacionar o AUTH_SECRET exige atualizar o verify token no
 * app da Meta (mesmo custo da rotação de qualquer secret do sistema).
 */
export function sharedWebhookVerifyToken(authSecret: string): string {
  return createHmac('sha256', authSecret)
    .update('smartatende-whatsapp-shared-webhook-v1')
    .digest('base64url');
}

/**
 * Valida `X-Hub-Signature-256: sha256=<hex>` (Meta WhatsApp Cloud API)
 * sobre o corpo BRUTO do request — comparação em tempo constante.
 */
export function verifyWhatsAppWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  appSecret: string,
): boolean {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim());
  if (!match) return false;

  const expected = createHmac('sha256', appSecret).update(rawBody, 'utf8').digest();
  const provided = Buffer.from(match[1] ?? '', 'hex');
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
