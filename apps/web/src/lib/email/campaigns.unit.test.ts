/**
 * Unit de campanhas (Fase 8): só as funções puras — formação do link de
 * descadastro e normalização do hash de opt-out. Sem banco/rede.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { buildOptOutLink, emailHashOf } from '@/lib/email/campaigns';
import { emailHash } from '@/lib/email/tokens';

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  delete process.env.APP_URL;
  delete process.env.NEXT_PUBLIC_APP_URL;
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('buildOptOutLink', () => {
  it('monta o link com a URL pública sem barra final', () => {
    process.env.APP_URL = 'https://smartatende.com/';
    expect(buildOptOutLink('abc123')).toBe('https://smartatende.com/api/descadastro?token=abc123');
  });

  it('cai para NEXT_PUBLIC_APP_URL quando APP_URL ausente', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3100';
    expect(buildOptOutLink('xyz')).toBe('http://localhost:3100/api/descadastro?token=xyz');
  });

  it('devolve o caminho relativo sem nenhuma URL base', () => {
    expect(buildOptOutLink('token-1')).toBe('/api/descadastro?token=token-1');
  });
});

describe('emailHashOf', () => {
  it('normaliza caixa e espaços antes de hashear (mesma chave de opt-out)', () => {
    expect(emailHashOf('Maria@Exemplo.COM ')).toBe(emailHash('maria@exemplo.com'));
  });
});
