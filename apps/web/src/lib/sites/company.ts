// ─── Extração heurística de páginas de empresa — Fase 9 ────────────
// Para sites institucionais, a "oferta" da campanha é a PÁGINA de
// anúncio escolhida (ex.: /promocao ou /lancamento): lista as páginas
// internas (mesmo host, sem hash/query/mailto) e os metadados og:* para
// título/descrição/imagem do preview.

import { load } from 'cheerio';

export type CompanyPage = { name: string; url: string };

const SKIP_PROTOCOLS = /^(mailto:|tel:|javascript:|data:|#)/i;

function sameOrigin(absolute: URL, baseUrl: URL): boolean {
  return absolute.hostname === baseUrl.hostname;
}

/** Páginas internas do site (cap 10), ordenadas como aparecem no HTML. */
export function extractCompanyPages(html: string, baseUrl: string): CompanyPage[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const $ = load(html);
  const pages: CompanyPage[] = [];
  const seen = new Set<string>();

  $('a[href]').each((_, el) => {
    if (pages.length >= 10) return;
    const rawHref = ($(el).attr('href') ?? '').trim();
    if (!rawHref || SKIP_PROTOCOLS.test(rawHref)) return;
    let absolute: URL;
    try {
      absolute = new URL(rawHref, base);
    } catch {
      return;
    }
    if (!sameOrigin(absolute, base)) return;
    if (absolute.hash || absolute.search) return;
    const path = absolute.pathname.replace(/\/+$/, '');
    if (path === '' || path === '/') return;
    if (seen.has(path)) return;
    seen.add(path);
    const name = $(el).text().trim().replace(/\s+/g, ' ');
    if (!name) return; // link de imagem/nav sem texto não vira página
    pages.push({ name, url: absolute.href });
  });

  return pages;
}

export type CompanyMeta = {
  title: string | null;
  description: string | null;
  imageUrl: string | null;
};

/** og:* com fallback em <title>/<meta name="description">. */
export function extractCompanyMeta(html: string): CompanyMeta {
  const $ = load(html);
  const title =
    $('meta[property="og:title"]').attr('content')?.trim() ??
    $('title').first().text().trim() ??
    null;
  const description =
    $('meta[property="og:description"]').attr('content')?.trim() ??
    $('meta[name="description"]').attr('content')?.trim() ??
    null;
  const imageUrl = $('meta[property="og:image"]').attr('content')?.trim() ?? null;
  return { title, description, imageUrl };
}
