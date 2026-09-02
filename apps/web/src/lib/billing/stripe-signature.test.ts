import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  STRIPE_SIGNATURE_TOLERANCE_SECONDS,
  verifyStripeWebhookSignature,
} from '@/lib/billing/stripe-signature';

const SECRET = 'whsec_teste';
const BODY = JSON.stringify({ id: 'evt_123', type: 'checkout.session.completed' });

/** Gera o header `Stripe-Signature` como o Stripe (v1 = HMAC de t.body). */
function sign(body: string, secret: string, timestamp: number = Math.floor(Date.now() / 1000)) {
  const signedPayload = `${timestamp}.${body}`;
  const signature = createHmac('sha256', secret).update(signedPayload, 'utf8').digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

describe('verifyStripeWebhookSignature', () => {
  it('aceita assinatura válida', () => {
    expect(verifyStripeWebhookSignature(BODY, sign(BODY, SECRET), SECRET)).toBe(true);
  });

  it('aceita múltiplas assinaturas quando uma é válida (rotação de secret)', () => {
    const valid = sign(BODY, SECRET);
    const rotated = `t=${Math.floor(Date.now() / 1000)},v1=${'a'.repeat(64)}`;
    expect(
      verifyStripeWebhookSignature(BODY, `${rotated},v1=${valid.split(',v1=')[1]}`, SECRET),
    ).toBe(true);
  });

  it('rejeita corpo adulterado', () => {
    const tampered = BODY.replace('evt_123', 'evt_999');
    expect(verifyStripeWebhookSignature(tampered, sign(BODY, SECRET), SECRET)).toBe(false);
  });

  it('rejeita secret errada', () => {
    expect(verifyStripeWebhookSignature(BODY, sign(BODY, SECRET), 'whsec_outra')).toBe(false);
  });

  it('rejeita timestamp muito antigo (replay)', () => {
    const old = Math.floor(Date.now() / 1000) - STRIPE_SIGNATURE_TOLERANCE_SECONDS - 60;
    expect(verifyStripeWebhookSignature(BODY, sign(BODY, SECRET, old), SECRET)).toBe(false);
  });

  it('rejeita timestamp futuro', () => {
    const future = Math.floor(Date.now() / 1000) + STRIPE_SIGNATURE_TOLERANCE_SECONDS + 60;
    expect(verifyStripeWebhookSignature(BODY, sign(BODY, SECRET, future), SECRET)).toBe(false);
  });

  it('rejeita header malformado', () => {
    expect(verifyStripeWebhookSignature(BODY, '', SECRET)).toBe(false);
    expect(verifyStripeWebhookSignature(BODY, 'v1=abc', SECRET)).toBe(false); // sem t=
    expect(verifyStripeWebhookSignature(BODY, 't=abc,v1=def', SECRET)).toBe(false); // t não numérico
    expect(verifyStripeWebhookSignature(BODY, `t=${Math.floor(Date.now() / 1000)}`, SECRET)).toBe(
      false,
    ); // sem v1
  });
});
