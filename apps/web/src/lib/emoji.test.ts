import { describe, expect, it } from 'vitest';

import { ALL_EMOJIS, EMOJI_CATEGORIES, filterEmojis, insertEmojiAt } from '@/lib/emoji';

describe('curadoria de emojis', () => {
  it('tem categorias com rótulos únicos por emoji', () => {
    expect(EMOJI_CATEGORIES.length).toBeGreaterThan(5);
    const chars = new Set(ALL_EMOJIS.map((emoji) => emoji.char));
    expect(chars.size).toBe(ALL_EMOJIS.length); // sem duplicatas
    expect(ALL_EMOJIS.every((emoji) => emoji.label.trim().length > 0)).toBe(true);
  });
});

describe('filterEmojis', () => {
  it('vazio devolve todos', () => {
    expect(filterEmojis('')).toHaveLength(ALL_EMOJIS.length);
    expect(filterEmojis('   ')).toHaveLength(ALL_EMOJIS.length);
  });

  it('busca por rótulo exato', () => {
    const result = filterEmojis('fogo');
    expect(result).toContainEqual({ char: '🔥', label: 'fogo' });
  });

  it('é insensível a caixa e acentos', () => {
    expect(filterEmojis('FOGO').map((emoji) => emoji.char)).toContain('🔥');
    // "coracao" acha "coração" (e rótulos que contêm "coração").
    expect(filterEmojis('coracao').map((emoji) => emoji.char)).toContain('❤️');
    expect(filterEmojis('COMEMORACAO').map((emoji) => emoji.char)).toContain('🙌');
  });

  it('devolve vazio para nada que case', () => {
    expect(filterEmojis('xyzzy-nada')).toHaveLength(0);
  });
});

describe('insertEmojiAt', () => {
  it('insere na posição do cursor', () => {
    expect(insertEmojiAt('ola mundo', '🔥', 4, 4)).toEqual({
      value: 'ola 🔥mundo',
      cursor: 6,
    });
  });

  it('substitui a seleção', () => {
    expect(insertEmojiAt('ola mundo', '🔥', 0, 3)).toEqual({ value: '🔥 mundo', cursor: 2 });
  });

  it('clampa posições fora do texto', () => {
    expect(insertEmojiAt('abc', '🔥', 99, 99)).toEqual({ value: 'abc🔥', cursor: 5 });
    expect(insertEmojiAt('abc', '🔥', -5, -1)).toEqual({ value: '🔥abc', cursor: 2 });
  });

  it('emojis de surrogate pair avançam o cursor em UMA unidade', () => {
    // 😀 = 2 unidades UTF-16; o cursor sai logo após o emoji completo.
    const result = insertEmojiAt('oi', '😀', 2, 2);
    expect(result.value).toBe('oi😀');
    expect(result.cursor).toBe(2 + '😀'.length);
    expect(result.value.slice(0, result.cursor)).toBe('oi😀');
  });
});
