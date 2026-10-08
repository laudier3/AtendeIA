import { describe, expect, it } from 'vitest';
import { parseEnv } from './env';

const baseEnv = {
  APP_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
};

describe('parseEnv', () => {
  it('valida um ambiente mínimo completo', () => {
    const env = parseEnv(baseEnv);
    expect(env.NODE_ENV).toBe('development'); // default aplicado
    expect(env.DATABASE_URL).toBe(baseEnv.DATABASE_URL);
  });

  it('falha claramente quando DATABASE_URL falta', () => {
    const { DATABASE_URL: _omitido, ...semDatabaseUrl } = baseEnv;
    expect(() => parseEnv(semDatabaseUrl)).toThrow(/DATABASE_URL é obrigatória/);
  });

  it('falha claramente quando REDIS_URL falta', () => {
    const { REDIS_URL: _omitido, ...semRedisUrl } = baseEnv;
    expect(() => parseEnv(semRedisUrl)).toThrow(/REDIS_URL é obrigatória/);
  });

  it('falha quando APP_URL não é uma URL válida', () => {
    expect(() => parseEnv({ ...baseEnv, APP_URL: 'nao-e-url' })).toThrow(/APP_URL/);
  });

  it('lista todos os problemas de uma vez', () => {
    expect(() => parseEnv({ NODE_ENV: 'development' })).toThrow(
      /APP_URL[\s\S]*DATABASE_URL[\s\S]*REDIS_URL/,
    );
  });
});

describe('parseEnv — AUTH_SECRET em produção', () => {
  it('aceita AUTH_SECRET presente em produção', () => {
    const env = parseEnv({ ...baseEnv, NODE_ENV: 'production', AUTH_SECRET: 'segredo' });
    expect(env.AUTH_SECRET).toBe('segredo');
  });

  it('falha em produção sem AUTH_SECRET (cripto do projeto quebraria em silêncio)', () => {
    expect(() => parseEnv({ ...baseEnv, NODE_ENV: 'production' })).toThrow(
      /AUTH_SECRET: obrigatória em produção/,
    );
  });

  it('continua opcional em desenvolvimento/teste', () => {
    expect(parseEnv(baseEnv).AUTH_SECRET).toBeUndefined();
    expect(parseEnv({ ...baseEnv, NODE_ENV: 'test' }).AUTH_SECRET).toBeUndefined();
  });
});

describe('parseEnv — Resend (Fase 8)', () => {
  it('aceita RESEND_API_KEY e RESEND_FROM juntos', () => {
    const env = parseEnv({
      ...baseEnv,
      RESEND_API_KEY: 're_teste',
      RESEND_FROM: 'smartatende <no-reply@exemplo.com>',
    });
    expect(env.RESEND_API_KEY).toBe('re_teste');
    expect(env.RESEND_FROM).toBe('smartatende <no-reply@exemplo.com>');
  });

  it('aceita o ambiente sem Resend (degradação honesta)', () => {
    const env = parseEnv(baseEnv);
    expect(env.RESEND_API_KEY).toBeUndefined();
    expect(env.RESEND_FROM).toBeUndefined();
  });

  it('rejeita RESEND_FROM muito curto com mensagem clara', () => {
    expect(() => parseEnv({ ...baseEnv, RESEND_FROM: 'ab' })).toThrow(/RESEND_FROM/);
  });

  it('trata RESEND_FROM vazio como ausente (placeholder no .env)', () => {
    const env = parseEnv({ ...baseEnv, RESEND_API_KEY: 're_teste', RESEND_FROM: '  ' });
    expect(env.RESEND_FROM).toBeUndefined();
    expect(env.RESEND_API_KEY).toBe('re_teste');
  });
});
