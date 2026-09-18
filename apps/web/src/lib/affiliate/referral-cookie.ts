// Cookie de atribuição de indicação — lib PURA (sem Next/server-only):
// testável em node sem mocks. O valor é
// `<code>.<visitorId>.<expUnix>.<hmac-sha256>` — a assinatura (chave
// derivada de AUTH_SECRET) torna a atribuição inviolável: adulterar o
// cookie invalida o HMAC e a indicação é simplesmente ignorada. O
// afiliado NUNCA vem de campo do frontend — só deste cookie validado,
// lido no servidor no momento do cadastro.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const REFERRAL_COOKIE = 'smartatende_ref';

/** Id anônimo do visitante — nunca um identificador do usuário. */
export function createVisitorId(): string {
  return randomBytes(16).toString('base64url');
}

/** sha256 do visitorId — o que fica gravado em banco (minimização LGPD). */
export function visitorHashOf(visitorId: string): string {
  return createHash('sha256').update(visitorId, 'utf8').digest('hex');
}

export type ReferralCookiePayload = {
  code: string;
  visitorId: string;
  /** expiração em segundos Unix (janela de atribuição das settings). */
  exp: number;
};

export function signReferralCookie(payload: ReferralCookiePayload, authSecret: string): string {
  const body = `${payload.code}.${payload.visitorId}.${payload.exp}`;
  const sig = createHmac('sha256', authSecret).update(body, 'utf8').digest('base64url');
  return `${body}.${sig}`;
}

/** `null` para formato inválido, assinatura adulterada ou cookie expirado. */
export function parseReferralCookie(
  value: string,
  authSecret: string,
): ReferralCookiePayload | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const [code, visitorId, expRaw, sig] = parts;
  if (!code || !visitorId || !expRaw || !sig) return null;

  const body = `${code}.${visitorId}.${expRaw}`;
  const expected = createHmac('sha256', authSecret).update(body, 'utf8').digest('base64url');
  const provided = Buffer.from(sig, 'base64url');
  const expectedBuffer = Buffer.from(expected, 'base64url');
  if (provided.length !== expectedBuffer.length || !timingSafeEqual(provided, expectedBuffer)) {
    return null;
  }

  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(code)) return null;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(visitorId)) return null;
  return { code, visitorId, exp };
}
