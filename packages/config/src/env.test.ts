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
