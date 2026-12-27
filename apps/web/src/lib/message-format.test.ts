import { describe, expect, it } from 'vitest';

import { parseInlineFormatting, toWhatsAppFormatting } from './message-format';

describe('parseInlineFormatting', () => {
  it('negrito **x** vira token bold', () => {
    const tokens = parseInlineFormatting('Olá **Maria**, tudo bem?');
    expect(tokens).toContainEqual(
      expect.objectContaining({ text: 'Maria', bold: true, italic: false }),
    );
    expect(tokens.map((token) => token.text).join('')).toBe('Olá Maria, tudo bem?');
  });

  it('itálico *x* e riscado ~x~ viram tokens', () => {
    const tokens = parseInlineFormatting('*leve* e ~antigo~');
    expect(tokens).toContainEqual(expect.objectContaining({ text: 'leve', italic: true }));
    expect(tokens).toContainEqual(expect.objectContaining({ text: 'antigo', strike: true }));
  });

  it('quebras de linha viram tokens lineBreak', () => {
    const tokens = parseInlineFormatting('linha 1\nlinha 2');
    expect(tokens.some((token) => token.lineBreak)).toBe(true);
  });

  it('texto sem marcação vira um token único', () => {
    const tokens = parseInlineFormatting('texto simples');
    expect(tokens).toEqual([
      { text: 'texto simples', bold: false, italic: false, strike: false, lineBreak: false },
    ]);
  });

  it('matemática simples (2*2) não vira itálico', () => {
    const tokens = parseInlineFormatting('preço: 2*2=4');
    expect(tokens.map((token) => token.text).join('')).toBe('preço: 2*2=4');
    expect(tokens.every((token) => !token.italic)).toBe(true);
  });
});

describe('toWhatsAppFormatting', () => {
  it('**negrito** vira *negrito* (formatação nativa do WhatsApp)', () => {
    expect(toWhatsAppFormatting('Olá **Maria**!')).toBe('Olá *Maria*!');
  });

  it('__sublinhado__ vira _sublinhado_', () => {
    expect(toWhatsAppFormatting('__importante__')).toBe('_importante_');
  });

  it('~riscado~ permanece', () => {
    expect(toWhatsAppFormatting('~antigo~')).toBe('~antigo~');
  });
});
