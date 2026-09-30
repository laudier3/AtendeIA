// ─── Extração heurística de produtos — Fase 9 ──────────────────────
// Lê uma página com cheerio e monta candidatos a "oferta do dia" a
// partir de três fontes, em ordem de confiança:
//   1. JSON-LD (schema.org): Product direto, @graph, ItemList,
//      mainEntity — com name/url/image/offers.price;
//   2. meta og:product:* / og:price:* (produto em destaque);
//   3. links de produto (href com /produto|/product|/p/|/products/)
//      com imagem ou preço no bloco.
// URLs relativas viram absolutas com baseUrl; dedupe por URL; cap 20.

import { load } from 'cheerio';

export type ProductCandidate = {
  name: string;
  url: string;
  imageUrl: string | null;
  priceLabel: string | null;
};

export const PRODUCT_URL_RE = /(^|\/)(produto|product|products|p)(\/|-|s\/)/i;

/** "249.90", "1.249,90" ou "R$ 249,90" → número. Ambíguo sem vírgula
 * ("1.249"): ponto com ≤2 casas é decimal; 3 casas é milhar. */
function parsePriceNumber(raw: string): number | null {
  const cleaned = raw.replace(/[^\d.,-]/g, '');
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  if (lastComma > lastDot) {
    const whole = cleaned.slice(0, lastComma).replace(/\./g, '');
    return Number.parseFloat(`${whole}.${cleaned.slice(lastComma + 1)}`);
  }
  if (lastDot >= 0) {
    const frac = cleaned.slice(lastDot + 1);
    if (frac.length <= 2) return Number.parseFloat(cleaned.replace(/,/g, ''));
    return Number.parseFloat(cleaned.replace(/[.,]/g, '')); // milhar BR
  }
  return Number.parseFloat(cleaned);
}

/** "249.90" + "BRL" → "R$ 249,90"; texto não numérico volta como está. */
export function formatPriceLabel(rawPrice: unknown, currency: unknown): string | null {
  if (typeof rawPrice !== 'string' || rawPrice.trim() === '') return null;
  const number = parsePriceNumber(rawPrice);
  if (number === null || !Number.isFinite(number)) return rawPrice.trim(); // já é um rótulo
  const code = typeof currency === 'string' && currency.length === 3 ? currency : 'BRL';
  try {
    // Sempre pt-BR: as mensagens do painel e do WhatsApp são em português
    // ("US$ 79,90" — nunca o "$79.90" do en-US).
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: code,
    })
      .format(number)
      .replace(/ /g, ' '); // NBSP do Intl vira espaço comum
  } catch {
    return `R$ ${number.toFixed(2).replace('.', ',')}`;
  }
}

function resolveUrl(raw: string | undefined, baseUrl: string): string | null {
  if (!raw) return null;
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return null;
  }
}

function firstString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstString(item);
      if (found) return found;
    }
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const found = firstString(record.url ?? record['@id'] ?? record.contentUrl);
    if (found) return found;
  }
  return null;
}

type JsonLdProduct = {
  name: string | null;
  url: string | null;
  imageUrl: string | null;
  priceLabel: string | null;
};

function productFromNode(node: unknown, baseUrl: string): JsonLdProduct | null {
  if (!node || typeof node !== 'object') return null;
  const record = node as Record<string, unknown>;
  const type = record['@type'];
  const types = Array.isArray(type) ? type.map(String) : [String(type ?? '')];
  const isProduct = types.includes('Product');
  const isOffer = types.includes('Offer');
  if (!isProduct && !isOffer) return null;

  const name = firstString(record.name) ?? 'Produto';
  const url = resolveUrl(firstString(record.url ?? record['@id']) ?? undefined, baseUrl);
  const image = firstString(record.image) ?? null;
  const offers = (record.offers as Record<string, unknown> | undefined) ?? {};
  const price = offers.price ?? offers.lowPrice ?? record.price ?? record.lowPrice ?? null;
  const currency = offers.priceCurrency ?? record.priceCurrency ?? null;
  return {
    name,
    url: url ?? baseUrl,
    imageUrl: image ? resolveUrl(image, baseUrl) : null,
    priceLabel: formatPriceLabel(price, currency),
  };
}

/** Percorre o JSON-LD recursivamente: @graph, ItemList, mainEntity… */
function collectJsonLdProducts(node: unknown, baseUrl: string, out: JsonLdProduct[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdProducts(item, baseUrl, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const record = node as Record<string, unknown>;

  const product = productFromNode(node, baseUrl);
  if (product) out.push(product);

  const graph = record['@graph'];
  if (Array.isArray(graph)) for (const item of graph) collectJsonLdProducts(item, baseUrl, out);

  const list = record.itemListElement;
  if (Array.isArray(list)) {
    for (const entry of list) {
      const item = (entry as Record<string, unknown>).item ?? entry;
      collectJsonLdProducts(item, baseUrl, out);
    }
  }

  const mainEntity = record.mainEntity;
  if (mainEntity && typeof mainEntity === 'object') {
    collectJsonLdProducts(mainEntity, baseUrl, out);
  }
}

function extractFromJsonLd(html: string, baseUrl: string): JsonLdProduct[] {
  const found: JsonLdProduct[] = [];
  const $ = load(html);
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      collectJsonLdProducts(JSON.parse(raw), baseUrl, found);
    } catch {
      // JSON-LD malformado é comum — a página não é responsabilidade nossa.
    }
  });
  return found;
}

function extractFromOg(html: string, baseUrl: string): JsonLdProduct | null {
  const $ = load(html);
  const title = $('meta[property="og:title"]').attr('content')?.trim();
  const hasProductSignals =
    $('meta[property="og:type"]').attr('content')?.toLowerCase() === 'product' ||
    $('meta[property="og:product:price:amount"]').attr('content');
  if (!hasProductSignals) return null;
  return {
    name: title ?? 'Produto',
    url: resolveUrl($('meta[property="og:url"]').attr('content'), baseUrl) ?? baseUrl,
    imageUrl: resolveUrl($('meta[property="og:image"]').attr('content'), baseUrl),
    priceLabel: formatPriceLabel(
      $('meta[property="og:product:price:amount"]').attr('content'),
      $('meta[property="og:product:price:currency"]').attr('content'),
    ),
  };
}

const PRICE_TEXT_RE = /(?:R\$\s?)?\d{1,3}(?:\.\d{3})*,\d{2}/;

function extractFromAnchors(html: string, baseUrl: string): JsonLdProduct[] {
  const $ = load(html);
  const found: JsonLdProduct[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!PRODUCT_URL_RE.test(href)) return;
    const url = resolveUrl(href, baseUrl);
    if (!url) return;
    const img = $(el).find('img').first();
    const imageUrl = resolveUrl(img.attr('src'), baseUrl);
    const name = ($(el).text().trim() || img.attr('alt')?.trim() || '').replace(/\s+/g, ' ');
    // Preço no texto do bloco (card): procura no próprio link e nos pais.
    let priceLabel: string | null = null;
    const blockText = $(el).parent().text().concat(' ', $(el).text());
    const match = blockText.match(PRICE_TEXT_RE);
    if (match) priceLabel = match[0].replace(/\s/g, '');
    found.push({ name: name || 'Produto', url, imageUrl, priceLabel });
  });
  return found;
}

const MAX_CANDIDATES = 20;

/**
 * Candidatos a produto da página, ordenados por confiança (JSON-LD,
 * og:*, âncoras), sem duplicatas de URL, cap 20.
 */
export function extractProductCandidates(html: string, baseUrl: string): ProductCandidate[] {
  const candidates: ProductCandidate[] = [];
  const seen = new Set<string>();

  const push = (candidate: JsonLdProduct | null): void => {
    if (!candidate || candidates.length >= MAX_CANDIDATES) return;
    const url = candidate.url || baseUrl;
    if (seen.has(url)) return;
    seen.add(url);
    candidates.push({
      name: candidate.name || 'Produto',
      url,
      imageUrl: candidate.imageUrl,
      priceLabel: candidate.priceLabel,
    });
  };

  for (const product of extractFromJsonLd(html, baseUrl)) push(product);
  push(extractFromOg(html, baseUrl));
  for (const product of extractFromAnchors(html, baseUrl)) push(product);
  return candidates;
}
