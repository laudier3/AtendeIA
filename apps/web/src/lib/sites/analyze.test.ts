// ─── Testes do analyzer heurístico — Fase 9 ────────────────────────
// Puros: fixtures HTML em memória, sem rede/banco. As fixtures oficiais
// (ecommerce/empresa) validam o fluxo completo do preview; snippets
// sintéticos validam cada sinal isoladamente.

import { describe, expect, it, vi } from 'vitest';

// Mock no arquivo inteiro (vi.mock é hoisted): nenhum teste aqui precisa
// do guard real — só a orquestração do analyze.
vi.mock('@/lib/sites/ssrf-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sites/ssrf-guard')>();
  return {
    ...actual,
    safeFetchSiteHtml: async (url: string) => ({
      finalUrl: `${url}/`,
      html: ECOMMERCE_FIXTURE_HTML,
    }),
  };
});

import { analyzeSiteRaw } from '@/lib/sites/analyze';
import { detectSiteKind } from '@/lib/sites/classify';
import { extractCompanyMeta, extractCompanyPages } from '@/lib/sites/company';
import { COMPANY_FIXTURE_HTML, ECOMMERCE_FIXTURE_HTML } from '@/lib/sites/fixtures/ecommerce';
import { detectPlatform } from '@/lib/sites/platform';
import { extractProductCandidates, formatPriceLabel } from '@/lib/sites/products';

const BASE = 'https://loja.invalid/';
const FIXTURE_BASE = 'http://127.0.0.1:3100/api/e2e/fixtures/site';

describe('detectPlatform', () => {
  it('reconhece cada plataforma pela assinatura', () => {
    expect(detectPlatform('<script src="https://cdn.shopify.com/s/app.js">', BASE)).toBe('shopify');
    expect(detectPlatform('<img src="https://cdn.nuvemshop.com.br/x.jpg">', BASE)).toBe(
      'nuvemshop',
    );
    expect(detectPlatform('tray.com.br theme', BASE)).toBe('tray');
    expect(detectPlatform('https://vtexassets.com/app.js', BASE)).toBe('vtex');
    expect(detectPlatform('wp-content/plugins/woocommerce/assets/x.js', BASE)).toBe('woocommerce');
    expect(detectPlatform('cdn.lojaintegrada.com.br/x.js', BASE)).toBe('loja-integrada');
    expect(detectPlatform('wixstatic.com/x.js', BASE)).toBe('wix');
  });

  it('volta null sem assinatura', () => {
    expect(detectPlatform('<html>site comum</html>', BASE)).toBeNull();
  });
});

describe('formatPriceLabel', () => {
  it('formata preços numéricos em pt-BR', () => {
    expect(formatPriceLabel('249.90', 'BRL')).toBe('R$ 249,90');
    expect(formatPriceLabel('1.249,90', 'BRL')).toBe('R$ 1.249,90');
    expect(formatPriceLabel('79.9', 'USD')).toBe('US$ 79,90');
  });

  it('devolve rótulos prontos como estão', () => {
    expect(formatPriceLabel('R$ 249,90', null)).toBe('R$ 249,90');
    expect(formatPriceLabel('', null)).toBeNull();
    expect(formatPriceLabel(null, null)).toBeNull();
  });
});

describe('extractProductCandidates (fixture ecommerce)', () => {
  const products = extractProductCandidates(ECOMMERCE_FIXTURE_HTML, FIXTURE_BASE);

  it('extrai os 2 produtos do JSON-LD ItemList com preços formatados', () => {
    expect(products).toHaveLength(2);
    expect(products[0]).toMatchObject({
      name: 'Tênis Runner Pro',
      url: 'http://127.0.0.1:3100/products/tenis-runner-pro',
      priceLabel: 'R$ 249,90',
    });
    expect(products[1]).toMatchObject({
      name: 'Camiseta Algodão Premium',
      priceLabel: 'R$ 79,90',
    });
  });

  it('resolve URLs relativas contra a ORIGEM da base (root-relative)', () => {
    expect(products[0]?.imageUrl).toBe('http://127.0.0.1:3100/images/tenis-runner.jpg');
  });

  it('deduplica por URL (JSON-LD e âncoras apontam para o mesmo produto)', () => {
    const urls = products.map((p) => p.url);
    expect(new Set(urls).size).toBe(urls.length);
  });
});

describe('extractProductCandidates (sintético)', () => {
  it('usa og:product como candidato único quando não há JSON-LD', () => {
    const html = `
      <meta property="og:type" content="product">
      <meta property="og:title" content="Caneca Personalizada">
      <meta property="og:url" content="/caneca">
      <meta property="og:image" content="https://cdn.loja.invalid/caneca.jpg">
      <meta property="og:product:price:amount" content="59.90">
      <meta property="og:product:price:currency" content="BRL">
    `;
    const products = extractProductCandidates(html, BASE);
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      name: 'Caneca Personalizada',
      url: 'https://loja.invalid/caneca',
      imageUrl: 'https://cdn.loja.invalid/caneca.jpg',
      priceLabel: 'R$ 59,90',
    });
  });

  it('extrai de âncoras de produto com preço no bloco', () => {
    const html = `
      <div class="card">
        <a href="/produto/xyz"><img src="/img/xyz.jpg" alt="Produto X"><span>Produto X</span></a>
        <span>R$ 129,90</span>
      </div>
    `;
    const products = extractProductCandidates(html, BASE);
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      name: 'Produto X',
      url: 'https://loja.invalid/produto/xyz',
      priceLabel: 'R$129,90',
    });
  });

  it('ignora JSON-LD malformado sem quebrar', () => {
    const html = '<script type="application/ld+json">{quebrado</script>';
    expect(extractProductCandidates(html, BASE)).toEqual([]);
  });
});

describe('extractCompanyPages / extractCompanyMeta (fixture empresa)', () => {
  it('lista páginas internas sem hash/query/mailto e fora de casa', () => {
    const pages = extractCompanyPages(
      COMPANY_FIXTURE_HTML +
        '<a href="/x#secao">S</a><a href="mailto:a@b.c">E</a><a href="https://outro.site/">O</a>',
      FIXTURE_BASE,
    );
    expect(pages.map((p) => p.name)).toEqual(['Sobre nós', 'Empreendimentos', 'Contato']);
    expect(pages[0]?.url).toBe('http://127.0.0.1:3100/sobre');
  });

  it('extrai og:title/description/image', () => {
    expect(extractCompanyMeta(COMPANY_FIXTURE_HTML)).toEqual({
      title: 'Construtora Horizonte',
      description: 'Empreendimentos de alto padrão em São Paulo.',
      imageUrl: '/images/hero.jpg',
    });
  });
});

describe('detectSiteKind', () => {
  it('plataforma conhecida → ECOMMERCE mesmo sem produtos', () => {
    expect(detectSiteKind({ platform: 'shopify', productCount: 0, html: '', url: BASE })).toBe(
      'ECOMMERCE',
    );
  });

  it('JSON-LD de produto → ECOMMERCE', () => {
    expect(
      detectSiteKind({
        platform: null,
        productCount: 0,
        html: '<script type="application/ld+json">{"@type":"Product","name":"X"}</script>',
        url: BASE,
      }),
    ).toBe('ECOMMERCE');
  });

  it('densidade de links de produto > 10% → ECOMMERCE', () => {
    const html = `
      <a href="/products/a">A</a><a href="/products/b">B</a>
      <a href="/sobre">Sobre</a><a href="/contato">Contato</a><a href="/blog">Blog</a>
    `;
    expect(detectSiteKind({ platform: null, productCount: 0, html, url: BASE })).toBe('ECOMMERCE');
  });

  it('site comum → COMPANY (default)', () => {
    expect(
      detectSiteKind({ platform: null, productCount: 0, html: COMPANY_FIXTURE_HTML, url: BASE }),
    ).toBe('COMPANY');
  });
});

describe('analyzeSiteRaw (orquestração com fetch mockado)', () => {
  it('fixture ecommerce → ECOMMERCE com 2 produtos e meta', async () => {
    const analysis = await analyzeSiteRaw('https://loja.invalid');
    expect(analysis.kind).toBe('ECOMMERCE');
    expect(analysis.products).toHaveLength(2);
    // og:title tem precedência sobre <title> (curado pelo dono do site).
    expect(analysis.title).toBe('Tênis Runner Pro');
  });
});
