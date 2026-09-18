import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  campaignRateLimitKey,
  emailVerifyRateLimitKeys,
  passwordResetRateLimitKeys,
  resetTokenRateLimitKey,
  EMAIL_RATE_LIMITS,
} from './rate-limit-core';

/**
 * Chaves e limites dos rate limits da Fase 8 (unit, sem Redis). As chaves
 * são a fonte da política de janela dos wrappers em rate-limit.ts — o
 * contrato aqui é o formato do namespace no Redis.
 */

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('chaves dos rate limits de e-mail (Fase 8)', () => {
  it('recuperação de senha: e-mail com hash sha256 + IP', () => {
    const keys = passwordResetRateLimitKeys('a@b.com', '10.0.0.1');
    expect(keys).toEqual([
      `ratelimit:password-reset:email:${sha256('a@b.com')}`,
      'ratelimit:password-reset:ip:10.0.0.1',
    ]);
  });

  it('reenvio de confirmação: e-mail com hash sha256 + IP', () => {
    const keys = emailVerifyRateLimitKeys('a@b.com', '10.0.0.2');
    expect(keys).toEqual([
      `ratelimit:email-verify:email:${sha256('a@b.com')}`,
      'ratelimit:email-verify:ip:10.0.0.2',
    ]);
  });

  it('token de reset: chave única por tokenHash', () => {
    expect(resetTokenRateLimitKey('abc123')).toBe('ratelimit:reset-token:abc123');
  });

  it('campanhas: chave por tenant', () => {
    expect(campaignRateLimitKey('tenant-1')).toBe('ratelimit:campaigns:tenant-1');
  });

  it('limites nomeados coerentes com a spec §30', () => {
    expect(EMAIL_RATE_LIMITS).toEqual({
      passwordReset: 3,
      emailVerify: 3,
      resetTokenAttempts: 5,
      campaignsPerHour: 5,
    });
  });
});
