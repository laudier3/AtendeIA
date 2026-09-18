import { describe, expect, it } from 'vitest';

import {
  buildMemoryBlock,
  extractPreferences,
  mergePreferences,
  normalizeForMemory,
  parsePreferences,
  type ContactPreferences,
} from '@/lib/ai/contact-memory';

function empty(): ContactPreferences {
  return { sizes: [], interests: [], dislikes: [] };
}

describe('normalizeForMemory', () => {
  it('trima, minúsculas e remove acentos', () => {
    expect(normalizeForMemory('  Até R$ 150, quero Massagem ')).toBe('ate r$ 150, quero massagem');
  });
});

describe('extractPreferences', () => {
  it('extrai nome declarado ("me chamo", "meu nome é", "sou a")', () => {
    expect(extractPreferences('me chamo Ana Luiza').name).toBe('Ana Luiza');
    expect(extractPreferences('meu nome é Ana').name).toBe('Ana');
    expect(extractPreferences('sou a Ana').name).toBe('Ana');
  });

  it('extrai tamanhos (P/M/G/GG e numéricos 34–46)', () => {
    expect(extractPreferences('uso tamanho M').sizes).toEqual(['m']);
    expect(extractPreferences('quero G e GG').sizes).toEqual(['g', 'gg']);
    expect(extractPreferences('meu número é 38').sizes).toEqual(['38']);
  });

  it('extrai faixas de preço nas quatro formas', () => {
    expect(extractPreferences('quero algo até R$ 150').priceMax).toBe(150);
    expect(extractPreferences('no máximo 200').priceMax).toBe(200);
    expect(extractPreferences('entre 100 e 200').priceMin).toBe(100);
    expect(extractPreferences('entre 100 e 200').priceMax).toBe(200);
    expect(extractPreferences('a partir de 80').priceMin).toBe(80);
    expect(extractPreferences('até 1.200').priceMax).toBe(1200); // separador de milhar
  });

  it('extrai interesses do segmento por palavra-chave', () => {
    expect(extractPreferences('quanto custa uma manicure?').interests).toEqual(['manicure']);
    expect(extractPreferences('faço barba e sobrancelha').interests).toContain('barba');
  });

  it('extrai aversões explícitas', () => {
    expect(extractPreferences('não gosto de massagem').dislikes).toEqual(['massagem']);
    expect(extractPreferences('tenho medo de agulha').dislikes).toEqual(['agulha']);
  });

  it('mensagem sem sinais → extração vazia', () => {
    expect(extractPreferences('olá, tudo bem?')).toEqual({});
  });

  it('nunca lança', () => {
    expect(() => extractPreferences('')).not.toThrow();
    expect(() => extractPreferences('!!! 123 $$%')).not.toThrow();
  });
});

describe('mergePreferences', () => {
  it('só adiciona: nunca sobrescreve nome nem faixa de preço', () => {
    const existing: ContactPreferences = {
      name: 'Ana',
      priceMax: 100,
      sizes: ['m'],
      interests: ['manicure'],
      dislikes: [],
    };
    const merged = mergePreferences(
      existing,
      extractPreferences('me chamo Beatriz, até R$ 300, tamanho G'),
    );
    expect(merged.name).toBe('Ana');
    expect(merged.priceMax).toBe(100);
    expect(merged.sizes).toEqual(['m', 'g']);
  });

  it('deduplica arrays e preserva o que já existia', () => {
    const existing: ContactPreferences = { ...empty(), interests: ['manicure'] };
    const merged = mergePreferences(
      existing,
      extractPreferences('quanto custa a manicure e a barba?'),
    );
    expect(merged.interests).toEqual(['manicure', 'barba']);
  });

  it('mescla vazio não muda nada', () => {
    const existing: ContactPreferences = { ...empty(), name: 'Ana' };
    expect(mergePreferences(existing, {})).toEqual(existing);
  });
});

describe('parsePreferences', () => {
  it('JSON malformado/tipos errados → memória zerada, nunca lança', () => {
    expect(parsePreferences(null)).toEqual({ sizes: [], interests: [], dislikes: [] });
    expect(parsePreferences('não é json')).toEqual({ sizes: [], interests: [], dislikes: [] });
    expect(parsePreferences({ sizes: [1, 2], priceMax: 'abc' })).toEqual({
      sizes: [],
      interests: [],
      dislikes: [],
    });
  });

  it('filtra itens não-string e trunca tamanho', () => {
    const parsed = parsePreferences({ sizes: ['m', 3, null], interests: ['x'.repeat(100)] });
    expect(parsed.sizes).toEqual(['m']);
    expect(parsed.interests[0]?.length).toBeLessThanOrEqual(40);
  });

  it('aceita campos válidos completos', () => {
    const parsed = parsePreferences({
      name: 'Ana',
      priceMin: 50,
      priceMax: 200,
      sizes: ['m'],
      interests: ['manicure'],
      dislikes: ['massagem'],
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(parsed.name).toBe('Ana');
    expect(parsed.priceMin).toBe(50);
    expect(parsed.priceMax).toBe(200);
    expect(parsed.updatedAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('buildMemoryBlock', () => {
  it('vazio (sem nada útil) → string vazia', () => {
    expect(buildMemoryBlock(empty(), null)).toBe('');
  });

  it('usa o nome declarado; sem ele, o nome do perfil da Meta', () => {
    expect(buildMemoryBlock({ ...empty(), name: 'Ana' }, null)).toContain('- Nome: Ana');
    expect(buildMemoryBlock(empty(), 'Maria')).toContain('- Nome: Maria');
  });

  it('lista tamanhos, interesses, aversões e faixa de preço', () => {
    const block = buildMemoryBlock(
      {
        name: 'Ana',
        sizes: ['m', 'g'],
        interests: ['manicure'],
        dislikes: ['massagem'],
        priceMin: 100,
        priceMax: 200,
      },
      null,
    );
    expect(block).toContain('- Tamanhos que usa: m, g');
    expect(block).toContain('- Interesses: manicure');
    expect(block).toContain('- Não gosta: massagem');
    expect(block).toContain('- Faixa de preço: R$ 100 a R$ 200');
  });

  it('faixa com só um limite é descrita como "até"/"a partir de"', () => {
    expect(buildMemoryBlock({ ...empty(), priceMax: 150 }, null)).toContain(
      '- Faixa de preço: até R$ 150',
    );
    expect(buildMemoryBlock({ ...empty(), priceMin: 80 }, null)).toContain(
      '- Faixa de preço: a partir de R$ 80',
    );
  });
});
