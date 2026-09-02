import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  decryptSecret,
  deriveEncryptionKey,
  encryptSecret,
  hashVerifyToken,
  verifyWhatsAppWebhookSignature,
} from '@/lib/whatsapp/crypto';

describe('encryptSecret/decryptSecret', () => {
  const SECRET = 'segredo-de-producao';

  it('faz roundtrip com a mesma chave', () => {
    const encrypted = encryptSecret(SECRET, 'chave-A');
    expect(encrypted.startsWith('v1.')).toBe(true);
    expect(encrypted).not.toContain(SECRET);
    expect(decryptSecret(encrypted, 'chave-A')).toBe(SECRET);
  });

  it('nunca produz o mesmo ciphertext para o mesmo texto (IV aleatório)', () => {
    const a = encryptSecret(SECRET, 'chave-A');
    const b = encryptSecret(SECRET, 'chave-A');
    expect(a).not.toBe(b);
    expect(decryptSecret(a, 'chave-A')).toBe(SECRET);
    expect(decryptSecret(b, 'chave-A')).toBe(SECRET);
  });

  it('retorna null com chave errada', () => {
    const encrypted = encryptSecret(SECRET, 'chave-A');
    expect(decryptSecret(encrypted, 'chave-B')).toBeNull();
  });

  it('retorna null para conteúdo adulterado (tamper no ciphertext/tag)', () => {
    const encrypted = encryptSecret(SECRET, 'chave-A');
    const parts = encrypted.split('.');
    const iv = parts[1] ?? '';
    const tag = parts[2] ?? '';
    const data = parts[3] ?? '';
    // Troca sempre o 1º caractere (mesmo que o base64 não contenha 'a').
    const flipped = (data[0] === 'a' ? 'b' : 'a') + data.slice(1);
    expect(decryptSecret(['v1', iv, tag, flipped].join('.'), 'chave-A')).toBeNull();
  });

  it('retorna null para formatos inválidos', () => {
    expect(decryptSecret('v2.abc.def.ghi', 'chave-A')).toBeNull();
    expect(decryptSecret('v1.abc', 'chave-A')).toBeNull();
    expect(decryptSecret('lixo', 'chave-A')).toBeNull();
    expect(decryptSecret('', 'chave-A')).toBeNull();
  });
});

describe('deriveEncryptionKey', () => {
  it('deriva 32 bytes determinísticos da secret', () => {
    const a = deriveEncryptionKey('AUTH_SECRET');
    const b = deriveEncryptionKey('AUTH_SECRET');
    expect(a.length).toBe(32);
    expect(a.equals(b)).toBe(true);
    expect(a.equals(deriveEncryptionKey('OUTRA'))).toBe(false);
  });
});

describe('hashVerifyToken', () => {
  it('é determinístico e não contém o token', () => {
    const hash = hashVerifyToken('token-de-verificacao');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashVerifyToken('token-de-verificacao')).toBe(hash);
    expect(hash).not.toContain('token-de-verificacao');
  });
});

describe('verifyWhatsAppWebhookSignature', () => {
  const SECRET = 'whatsapp-app-secret';
  const BODY = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });

  function sign(body: string): string {
    const digest = createHmac('sha256', SECRET).update(body, 'utf8').digest('hex');
    return `sha256=${digest}`;
  }

  it('aceita assinatura válida', () => {
    expect(verifyWhatsAppWebhookSignature(BODY, sign(BODY), SECRET)).toBe(true);
  });

  it('rejeita corpo adulterado', () => {
    const tampered = BODY.replace('[]', '[{}]');
    expect(verifyWhatsAppWebhookSignature(tampered, sign(BODY), SECRET)).toBe(false);
  });

  it('rejeita secret errada', () => {
    expect(verifyWhatsAppWebhookSignature(BODY, sign(BODY), 'outra-secret')).toBe(false);
  });

  it('rejeita header malformado ou ausente', () => {
    expect(verifyWhatsAppWebhookSignature(BODY, 'sha1=abc', SECRET)).toBe(false);
    expect(verifyWhatsAppWebhookSignature(BODY, '', SECRET)).toBe(false);
    expect(verifyWhatsAppWebhookSignature(BODY, 'sha256=', SECRET)).toBe(false);
    expect(verifyWhatsAppWebhookSignature(BODY, 'sha256=zzzz', SECRET)).toBe(false);
  });
});
