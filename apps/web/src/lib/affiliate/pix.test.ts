/**
 * Testes unitários da chave PIX (spec §18/§37) — sem banco, sem mocks:
 * normalização, validação por tipo e máscara. A máscara NUNCA pode
 * revelar a chave completa (o admin decripta pontualmente, auditado).
 */
import { describe, expect, it } from 'vitest';
import { maskPixKey, normalizePixKey, validatePixKey } from './pix';

const VALID_CPF = '52998224725';
const VALID_CPF_2 = '11144477735';
const VALID_CNPJ = '11222333000181';
const VALID_PHONE = '11999998888';
const VALID_UUID = '123e4567-e89b-42d3-a456-426614174000';

describe('normalizePixKey', () => {
  it('CPF/CNPJ/telefone ficam só com dígitos (máscara do input é removida)', () => {
    expect(normalizePixKey('CPF', '529.982.247-25')).toBe(VALID_CPF);
    expect(normalizePixKey('CNPJ', '11.222.333/0001-81')).toBe(VALID_CNPJ);
    expect(normalizePixKey('PHONE', '(11) 99999-8888')).toBe(VALID_PHONE);
  });

  it('e-mail e chave aleatória são trim + minúsculas', () => {
    expect(normalizePixKey('EMAIL', '  Joao.Silva@Email.com ')).toBe('joao.silva@email.com');
    expect(normalizePixKey('RANDOM', `  ${VALID_UUID.toUpperCase()} `)).toBe(VALID_UUID);
  });
});

describe('validatePixKey', () => {
  it('aceita CPF com dígitos verificadores corretos', () => {
    expect(validatePixKey('CPF', VALID_CPF)).toBeNull();
    expect(validatePixKey('CPF', VALID_CPF_2)).toBeNull();
  });

  it('rejeita CPF com dígitos errados ou sequência repetida', () => {
    expect(validatePixKey('CPF', '11111111111')).toBe('CPF inválido.');
    expect(validatePixKey('CPF', '52998224726')).toBe('CPF inválido.');
    expect(validatePixKey('CPF', '123')).toBe('CPF inválido.');
  });

  it('aceita CNPJ válido e rejeita CNPJ adulterado', () => {
    expect(validatePixKey('CNPJ', VALID_CNPJ)).toBeNull();
    expect(validatePixKey('CNPJ', '11222333000182')).toBe('CNPJ inválido.');
  });

  it('aceita e-mail bem formado e rejeita formatos inválidos', () => {
    expect(validatePixKey('EMAIL', 'joao@email.com')).toBeNull();
    expect(validatePixKey('EMAIL', 'joao@')).toBe('E-mail inválido.');
    expect(validatePixKey('EMAIL', 'sem arroba.com')).toBe('E-mail inválido.');
    expect(validatePixKey('EMAIL', 'a b@email.com')).toBe('E-mail inválido.');
  });

  it('aceita telefone br com DDD (10–11 dígitos) e rejeita o resto', () => {
    expect(validatePixKey('PHONE', VALID_PHONE)).toBeNull();
    expect(validatePixKey('PHONE', '2199999999')).toBeNull();
    expect(validatePixKey('PHONE', '999998888')).toBe(
      'Telefone inválido — use DDD + número, só dígitos.',
    );
  });

  it('chave aleatória exige UUID', () => {
    expect(validatePixKey('RANDOM', VALID_UUID)).toBeNull();
    expect(validatePixKey('RANDOM', 'chave-qualquer')).toBe('Chave aleatória deve ser um UUID.');
  });
});

describe('maskPixKey', () => {
  it('máscara de CPF mostra apenas os 2 últimos dígitos', () => {
    expect(maskPixKey('CPF', VALID_CPF)).toBe('***.***.***-25');
  });

  it('máscara de CNPJ mostra apenas os 2 últimos dígitos', () => {
    expect(maskPixKey('CNPJ', VALID_CNPJ)).toBe('**.***.***/****-81');
  });

  it('máscara de e-mail preserva só o início do local + domínio', () => {
    expect(maskPixKey('EMAIL', 'joao.silva@email.com')).toBe('jo***@email.com');
  });

  it('máscara de telefone mostra apenas os 2 últimos dígitos', () => {
    expect(maskPixKey('PHONE', VALID_PHONE)).toBe('(**) *****-88');
  });

  it('máscara de chave aleatória mostra só as pontas do UUID', () => {
    expect(maskPixKey('RANDOM', VALID_UUID)).toBe('123e***4000');
  });

  it('a máscara NUNCA contém a chave normalizada completa', () => {
    const cases = [
      ['CPF', VALID_CPF],
      ['CNPJ', VALID_CNPJ],
      ['EMAIL', 'joao.silva@email.com'],
      ['PHONE', VALID_PHONE],
      ['RANDOM', VALID_UUID],
    ] as const;
    for (const [type, value] of cases) {
      const masked = maskPixKey(type, value);
      expect(masked).not.toContain(value);
    }
    // Para e-mail, o local completo (identidade) nunca vaza na máscara.
    expect(maskPixKey('EMAIL', 'joao.silva@email.com')).not.toContain('joao.silva');
  });
});
