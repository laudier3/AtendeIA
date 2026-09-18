/**
 * State CSRF genérico de OAuth (AES-GCM + exp + nonce) — unidade pura,
 * sem rede/banco. Cobre: ida e volta com payload, tamper, expiração,
 * segredo errado, malformado e sobreposição dos campos de controle.
 */

import { describe, expect, it } from 'vitest';

import { OAUTH_STATE_TTL_MS, createOAuthState, verifyOAuthState } from '@/lib/oauth-state';

const SECRET = 'segredo-de-teste-32-bytes-minimo-ok!';

describe('oauth-state', () => {
  it('vai e volta preservando o payload do chamador', () => {
    const now = 1_700_000_000_000;
    const encoded = createOAuthState(SECRET, { mode: 'link', userId: 'abc' }, 60_000, now);
    const verified = verifyOAuthState(encoded, SECRET, now + 1_000);
    expect(verified).not.toBeNull();
    expect(verified?.mode).toBe('link');
    expect(verified?.userId).toBe('abc');
    expect(verified?.nonce).toEqual(expect.any(String));
    expect(verified?.exp).toBe(now + 60_000);
  });

  it('rejeita state adulterado (AES-GCM falha-fechada)', () => {
    const encoded = createOAuthState(SECRET, { mode: 'login' });
    const tampered = `${encoded.slice(0, -6)}AAAAAA`;
    expect(verifyOAuthState(tampered, SECRET)).toBeNull();
  });

  it('rejeita state expirado', () => {
    const now = 1_700_000_000_000;
    const encoded = createOAuthState(SECRET, {}, 60_000, now);
    expect(verifyOAuthState(encoded, SECRET, now + 60_001)).toBeNull();
  });

  it('aceita dentro da validade e rejeita no limite exato', () => {
    const now = 1_700_000_000_000;
    const encoded = createOAuthState(SECRET, {}, 60_000, now);
    expect(verifyOAuthState(encoded, SECRET, now + 59_999)).not.toBeNull();
    // exp <= now → null (validade estritamente no futuro)
    expect(verifyOAuthState(encoded, SECRET, now + 60_000)).toBeNull();
  });

  it('rejeita segredo errado e texto malformado', () => {
    const encoded = createOAuthState(SECRET, {});
    expect(verifyOAuthState(encoded, 'outro-segredo-completamente-diferente')).toBeNull();
    expect(verifyOAuthState('nao-e-um-state', SECRET)).toBeNull();
    expect(verifyOAuthState('', SECRET)).toBeNull();
  });

  it('dados do payload não sobrepõem exp/nonce de controle', () => {
    const now = 1_700_000_000_000;
    const encoded = createOAuthState(SECRET, { exp: 'falso', nonce: 'falso' }, 60_000, now);
    const verified = verifyOAuthState(encoded, SECRET, now + 1_000);
    // O nonce do estado de controle substituiu o do payload; o exp é número real.
    expect(verified?.nonce).not.toBe('falso');
    expect(verified?.exp).toBe(now + 60_000);
  });

  it('expõe a constante de validade padrão', () => {
    expect(OAUTH_STATE_TTL_MS).toBe(10 * 60_000);
  });
});
