/**
 * Testes unitários do cookie de atribuição (spec §9/§11) — lib pura, sem
 * banco. A atribuição é inviolável: adulterar qualquer parte invalida o
 * HMAC e o parse devolve null (a indicação é simplesmente ignorada).
 */
import { describe, expect, it } from 'vitest';
import {
  createVisitorId,
  parseReferralCookie,
  signReferralCookie,
  visitorHashOf,
} from './referral-cookie';

const SECRET = 'auth-secret-de-teste-32-bytes-minimo';

function makePayload(overrides: Partial<{ code: string; visitorId: string; exp: number }> = {}) {
  return {
    code: 'abc123xyz789',
    visitorId: createVisitorId(),
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  };
}

describe('signReferralCookie / parseReferralCookie', () => {
  it('roundtrip: cookie assinado volta com o payload original', () => {
    const payload = makePayload();
    const cookie = signReferralCookie(payload, SECRET);
    expect(parseReferralCookie(cookie, SECRET)).toEqual(payload);
  });

  it('assinatura de OUTRA chave é rejeitada (não confunde afiliados)', () => {
    const cookie = signReferralCookie(makePayload(), SECRET);
    expect(parseReferralCookie(cookie, 'outra-chave-completamente-diferente')).toBeNull();
  });

  it('adulterar o código invalida o cookie', () => {
    const payload = makePayload();
    const cookie = signReferralCookie(payload, SECRET);
    const [code, ...rest] = cookie.split('.');
    const tampered = [code === 'abc123xyz789' ? 'ATACANTE123' : code, ...rest].join('.');
    expect(parseReferralCookie(tampered, SECRET)).toBeNull();
  });

  it('adulterar o visitorId invalida o cookie', () => {
    const payload = makePayload();
    const cookie = signReferralCookie(payload, SECRET);
    const [code, visitorId, exp, sig] = cookie.split('.');
    const other = Buffer.from('x'.repeat(visitorId!.length), 'utf8').toString('base64url');
    const tampered = [code, other, exp, sig].join('.');
    expect(parseReferralCookie(tampered, SECRET)).toBeNull();
  });

  it('cookie expirado (janela vencida) é rejeitado', () => {
    const payload = makePayload({ exp: Math.floor(Date.now() / 1000) - 60 });
    const cookie = signReferralCookie(payload, SECRET);
    expect(parseReferralCookie(cookie, SECRET)).toBeNull();
  });

  it('formatos malformados são rejeitados sem lançar', () => {
    expect(parseReferralCookie('', SECRET)).toBeNull();
    expect(parseReferralCookie('a.b.c', SECRET)).toBeNull();
    expect(parseReferralCookie('a.b.c.d.e', SECRET)).toBeNull();
    expect(parseReferralCookie('....', SECRET)).toBeNull();
    expect(parseReferralCookie('não-é-base64url.😀.1.sig', SECRET)).toBeNull();
  });

  it('código com charset fora do esperado é rejeitado', () => {
    const payload = makePayload({ code: 'código com espaço!' });
    const cookie = signReferralCookie(payload, SECRET);
    expect(parseReferralCookie(cookie, SECRET)).toBeNull();
  });

  it('visitorId curto demais ou com charset inválido é rejeitado', () => {
    const payload = makePayload({ visitorId: 'abc' });
    const cookie = signReferralCookie(payload, SECRET);
    expect(parseReferralCookie(cookie, SECRET)).toBeNull();
  });

  it('exp não numérico é rejeitado', () => {
    const payload = { code: 'abc123', visitorId: createVisitorId(), exp: Number.NaN };
    const cookie = signReferralCookie(payload, SECRET);
    expect(parseReferralCookie(cookie, SECRET)).toBeNull();
  });
});

describe('visitorHashOf / createVisitorId', () => {
  it('hash do visitante é sha256 hex determinístico (minimização LGPD)', () => {
    const id = createVisitorId();
    expect(visitorHashOf(id)).toMatch(/^[0-9a-f]{64}$/);
    expect(visitorHashOf(id)).toBe(visitorHashOf(id));
    expect(visitorHashOf(id)).not.toBe(visitorHashOf(createVisitorId()));
    // Nunca guarda o id puro — o hash não contém o valor original.
    expect(visitorHashOf(id)).not.toContain(id);
  });

  it('visitorIds são únicos e longos o bastante para não adivinhar', () => {
    const a = createVisitorId();
    const b = createVisitorId();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(20); // 16 bytes base64url
  });
});
