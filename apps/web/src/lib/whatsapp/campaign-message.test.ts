/**
 * Unit dos builders de mensagem de campanha (Fase 9): puros, sem rede.
 * Cobre o contrato dos limites da Meta — caption de imagem 1024, body de
 * template 4096 — e a regra de corte: custom primeiro, base por último.
 */
import { describe, expect, it } from 'vitest';

import {
  buildCompanyPageText,
  buildOfferCaption,
  buildTemplateBody,
  MAX_IMAGE_CAPTION,
  MAX_TEMPLATE_BODY,
  truncateSafe,
  type CampaignOffer,
} from './campaign-message';

const PRODUCT: CampaignOffer = {
  title: 'Tênis Runner Pro',
  priceLabel: 'R$ 249,90',
  url: 'https://loja.invalid/products/tenis',
};
const PAGE: CampaignOffer = {
  title: 'Construtora Horizonte',
  priceLabel: null,
  url: 'https://site.invalid/empreendimentos',
};

/** UTF-16 bem-formado (sem surrogate isolado) — a Meta rejeita malformado. */
function isWellFormed(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

describe('buildOfferCaption', () => {
  it('monta oferta com emoji, preço e link', () => {
    expect(buildOfferCaption(PRODUCT)).toEqual({
      body: '🔥 Oferta do dia: Tênis Runner Pro\n💰 R$ 249,90\n👉 https://loja.invalid/products/tenis',
      truncated: false,
    });
  });

  it('omite a linha de preço quando não há', () => {
    expect(buildOfferCaption(PAGE)).toEqual({
      body: '🔥 Oferta do dia: Construtora Horizonte\n👉 https://site.invalid/empreendimentos',
      truncated: false,
    });
  });

  it('anexa o texto custom após linha em branco', () => {
    expect(buildOfferCaption(PRODUCT, '  Aproveite!  ')).toEqual({
      body: '🔥 Oferta do dia: Tênis Runner Pro\n💰 R$ 249,90\n👉 https://loja.invalid/products/tenis\n\nAproveite!',
      truncated: false,
    });
  });

  it('corta o custom primeiro para caber em 1024 — o link da oferta sobrevive', () => {
    const custom = 'x'.repeat(2000);
    const result = buildOfferCaption(PRODUCT, custom);
    expect(result.truncated).toBe(true);
    expect(result.body.length).toBeLessThanOrEqual(MAX_IMAGE_CAPTION);
    expect(result.body).toContain('👉 https://loja.invalid/products/tenis');
  });

  it('base acima do limite → corte duro no cap', () => {
    const giant: CampaignOffer = {
      title: 'T'.repeat(2000),
      priceLabel: null,
      url: 'https://x.invalid',
    };
    const result = buildOfferCaption(giant);
    expect(result.truncated).toBe(true);
    expect(result.body).toHaveLength(MAX_IMAGE_CAPTION);
  });
});

describe('buildCompanyPageText', () => {
  it('título + link sem emoji de oferta (texto puro p/ type text)', () => {
    expect(buildCompanyPageText(PAGE, 'Venha conhecer!')).toEqual({
      body: 'Construtora Horizonte\n👉 https://site.invalid/empreendimentos\n\nVenha conhecer!',
      truncated: false,
    });
  });
});

describe('buildTemplateBody', () => {
  it('mesmo formato da caption, mas aceita texto maior (4096)', () => {
    const custom = 'y'.repeat(3000);
    const result = buildTemplateBody(PRODUCT, custom);
    expect(result.truncated).toBe(false);
    expect(result.body).toContain('🔥 Oferta do dia: Tênis Runner Pro');
    expect(result.body.length).toBeLessThanOrEqual(MAX_TEMPLATE_BODY);
  });

  it('corta acima de 4096 (caption cortaria já em 1024)', () => {
    const custom = 'y'.repeat(5000);
    const result = buildTemplateBody(PRODUCT, custom);
    expect(result.truncated).toBe(true);
    expect(result.body.length).toBeLessThanOrEqual(MAX_TEMPLATE_BODY);
    expect(result.body).toContain('👉 https://loja.invalid/products/tenis');
  });
});

describe('campanha sem link (offer null)', () => {
  it('caption/texto/template com offer null saem só com o texto custom', () => {
    expect(buildOfferCaption(null, 'Só o texto!')).toEqual({
      body: 'Só o texto!',
      truncated: false,
    });
    expect(buildCompanyPageText(null, 'Só o texto!')).toEqual({
      body: 'Só o texto!',
      truncated: false,
    });
    expect(buildTemplateBody(null, 'Só o texto!')).toEqual({
      body: 'Só o texto!',
      truncated: false,
    });
  });

  it('offer null sem texto custom → corpo vazio (a action valida antes)', () => {
    expect(buildTemplateBody(null)).toEqual({ body: '', truncated: false });
  });

  it('offer null ainda respeita o limite de cada canal', () => {
    const custom = 'z'.repeat(1500);
    const template = buildTemplateBody(null, custom);
    expect(template.truncated).toBe(false);
    expect(template.body).toHaveLength(1500);

    const caption = buildOfferCaption(null, custom);
    expect(caption.truncated).toBe(true);
    expect(caption.body.length).toBeLessThanOrEqual(MAX_IMAGE_CAPTION);
  });
});

describe('emojis, acentos e quebras de linha (Feature emojis)', () => {
  it('emojis/accentos/quebras passam INTACTOS pelo builder (sem truncar)', () => {
    const custom = 'Olá, cliente! 🎉\nAproveite: até 50% OFF 😍✨\n— Equipe Café ☕';
    const result = buildTemplateBody(PRODUCT, custom);
    expect(result.truncated).toBe(false);
    expect(result.body).toContain(custom);
    expect(result.body).toContain('🔥 Oferta do dia: Tênis Runner Pro');
    expect(result.body).toContain('R$ 249,90');
  });

  it('campanha sem link mantém o texto do dono byte a byte', () => {
    const custom = 'Seu pedido #1234 🛍️ está pronto! ❤️';
    const result = buildCompanyPageText(null, custom);
    expect(result.truncated).toBe(false);
    expect(result.body).toBe(custom);
  });

  it('truncateSafe nunca corta um emoji no meio (surrogate pair intacto)', () => {
    const prefix = 'a'.repeat(10);
    const text = prefix + '😀😀';
    // max=11 cai no meio do 1º emoji (high surrogate em 11) — descarta o par.
    const cut = truncateSafe(text, 11);
    expect(cut).toBe(prefix);
    expect(isWellFormed(cut)).toBe(true);
    // Cortes exatos não perdem nada.
    expect(truncateSafe('abc', 5)).toBe('abc');
    expect(truncateSafe('a😀b', 3)).toBe('a😀');
  });

  it('caption no limite com emoji no corte sai bem-formada e dentro do limite', () => {
    const custom = '🔥'.repeat(600); // 1200 unidades UTF-16 — estoura 1024
    const result = buildOfferCaption(null, custom);
    expect(result.truncated).toBe(true);
    expect(result.body.length).toBeLessThanOrEqual(MAX_IMAGE_CAPTION);
    expect(isWellFormed(result.body)).toBe(true);
    expect(result.body.endsWith('🔥')).toBe(true);
  });
});
