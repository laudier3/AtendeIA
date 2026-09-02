// Verificação de assinatura de webhook do Stripe — lib PURA (node:crypto),
// sem depender do SDK: o caminho crítico (validar eventos) funciona mesmo
// sem o pacote `stripe`. Formato do header: `t=<timestamp>,v1=<sig>[,v1=<sig2>]`;
// HMAC-SHA256 sobre `t.<corpo bruto>` com comparação em tempo constante.

import { createHmac, timingSafeEqual } from 'node:crypto';

/** Tolerância de relógio (Stripe recomenda ~5 min para replays seguros). */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
): boolean {
  const pairs = signatureHeader.split(',').map((part) => part.trim());
  let timestamp: string | null = null;
  const signatures: string[] = [];

  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) return false;
    const key = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (key === 't') timestamp = value;
    else if (key === 'v1') signatures.push(value);
  }

  if (!timestamp || !/^\d{1,13}$/.test(timestamp) || signatures.length === 0) return false;

  // Rejeita eventos muito antigos/futuros (proteção contra replay).
  const ageSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (ageSeconds > STRIPE_SIGNATURE_TOLERANCE_SECONDS) return false;

  const signedPayload = `${timestamp}.${rawBody}`;
  const expected = createHmac('sha256', secret).update(signedPayload, 'utf8').digest();

  for (const signature of signatures) {
    const provided = Buffer.from(signature, 'hex');
    if (provided.length === expected.length && timingSafeEqual(provided, expected)) {
      return true;
    }
  }
  return false;
}
