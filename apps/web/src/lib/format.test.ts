import { describe, expect, it } from 'vitest';

import { formatPrice, parsePriceTextToCents } from './format';

describe('parsePriceTextToCents', () => {
  // Caso que queimou em produção (27/12): 99,90 nunca pode virar 9.990,00.
  it('99,90 vira 9990 centavos (vírgula decimal)', () => {
    expect(parsePriceTextToCents('99,90')).toBe(9990);
  });

  it('99.90 vira 9990 centavos (ponto decimal — bug do 100×)', () => {
    expect(parsePriceTextToCents('99.90')).toBe(9990);
  });

  it('9.990,00 vira 999000 centavos (milhar + vírgula)', () => {
    expect(parsePriceTextToCents('9.990,00')).toBe(999000);
  });

  it('1.234,56 vira 123456 centavos', () => {
    expect(parsePriceTextToCents('1.234,56')).toBe(123456);
  });

  it('9990 sem separador = 9990 reais', () => {
    expect(parsePriceTextToCents('9990')).toBe(999000);
  });

  it('9.990 com ponto = milhar (3 casas após o separador)', () => {
    expect(parsePriceTextToCents('9.990')).toBe(999000);
  });

  it('R$ 99,90 com símbolo é aceito', () => {
    expect(parsePriceTextToCents('R$ 99,90')).toBe(9990);
  });

  it('12,3 completa a segunda casa decimal', () => {
    expect(parsePriceTextToCents('12,3')).toBe(1230);
    expect(parsePriceTextToCents('12.3')).toBe(1230);
  });

  it('zero (serviço grátis) é aceito', () => {
    expect(parsePriceTextToCents('0')).toBe(0);
    expect(parsePriceTextToCents('0,00')).toBe(0);
  });

  it('vazio é null (sob consulta)', () => {
    expect(parsePriceTextToCents('')).toBeNull();
    expect(parsePriceTextToCents('   ')).toBeNull();
  });

  it('texto inválido é null', () => {
    expect(parsePriceTextToCents('abc')).toBeNull();
    expect(parsePriceTextToCents(',90')).toBeNull();
  });

  it('negativo é SEMPRE recusado (nunca vira positivo em silêncio)', () => {
    expect(parsePriceTextToCents('-10')).toBeNull();
    expect(parsePriceTextToCents('-10,00')).toBeNull();
    expect(parsePriceTextToCents('R$ -10')).toBeNull();
  });

  it('vários pontos são tratados como milhar (último separador vence)', () => {
    expect(parsePriceTextToCents('1.2.3,4')).toBe(12340);
  });

  it('"99," (vírgula sem centavos) completa para 99,00', () => {
    expect(parsePriceTextToCents('99,')).toBe(9900);
  });

  it('acima do teto (R$ 100.000) é null', () => {
    expect(parsePriceTextToCents('100.000,01')).toBeNull();
    expect(parsePriceTextToCents('100000')).toBe(10_000_000); // exatamente no teto
  });
});

describe('formatPrice', () => {
  it('formata centavos em pt-BR (espaço fino do locale)', () => {
    expect(formatPrice(9990).replace(/\u00a0/g, ' ')).toBe('R$ 99,90');
    expect(formatPrice(0).replace(/\u00a0/g, ' ')).toBe('R$ 0,00');
  });
});
