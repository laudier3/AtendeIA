// ─── Classificação do site (ecommerce × empresa) — Fase 9 ──────────
// Decide o kind por sinais cumulativos: plataforma conhecida, JSON-LD
// de Product/Offer, og:type=product ou densidade de links de produto.
// Default é COMPANY (nunca tratamos site comum como loja — o usuário
// pode forçar o kind na UI).

import { load } from 'cheerio';

import { PRODUCT_URL_RE } from './products';
import type { SitePlatform } from './platform';

export type SiteKind = 'ECOMMERCE' | 'COMPANY';

export type SiteKindInput = {
  platform: SitePlatform | null;
  productCount: number;
  html: string;
  url: string;
};

const PRODUCT_LINK_DENSITY_THRESHOLD = 0.1;

function hasJsonLdProduct(html: string): boolean {
  const $ = load(html);
  let found = false;
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      if (JSON.stringify(JSON.parse(raw)).includes('"Product"')) found = true;
    } catch {
      // JSON-LD malformado — ignora.
    }
  });
  return found;
}

function hasOgProduct(html: string): boolean {
  const $ = load(html);
  return (
    $('meta[property="og:type"]').attr('content')?.toLowerCase() === 'product' ||
    $('meta[property="og:product:price:amount"]').attr('content') !== undefined
  );
}

function productLinkDensity(html: string): number {
  const $ = load(html);
  let total = 0;
  let product = 0;
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('#')) return;
    total += 1;
    if (PRODUCT_URL_RE.test(href)) product += 1;
  });
  return total === 0 ? 0 : product / total;
}

export function detectSiteKind(input: SiteKindInput): SiteKind {
  if (input.platform) return 'ECOMMERCE';
  if (hasJsonLdProduct(input.html)) return 'ECOMMERCE';
  if (hasOgProduct(input.html)) return 'ECOMMERCE';
  if (productLinkDensity(input.html) > PRODUCT_LINK_DENSITY_THRESHOLD) return 'ECOMMERCE';
  return 'COMPANY';
}
