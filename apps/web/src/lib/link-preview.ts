// ─── Prévia de links — Feature 3 ──────────────────────────────────
// Quando o dono cola uma URL num campo de campanha, o painel mostra a
// prévia (og:* com fallback twitter:* e <title>) SEM deixar o navegador
// buscar: o fetch é do servidor com o guard SSRF completo da biblioteca
// de sites (DNS validado, IPs internos bloqueados, redirects revalidados,
// limite de tamanho). Cache por URL (10 min — hits NÃO consomem cota) e
// rate limit por tenant (10/h) protegem a porta de rede. O parser é puro
// (cheerio parseia, nunca executa HTML nem scripts).

import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { load } from 'cheerio';

import { enforceFixedWindowRateLimit } from '@/lib/rate-limit-service';
import { createRedisConnection } from '@/lib/redis';
import { safeFetchSiteHtml } from '@/lib/sites/ssrf-guard';

export { extractFirstUrl } from './extract-url';

const PREVIEW_LIMIT_PER_HOUR = 10;
const PREVIEW_WINDOW_SECONDS = 3600;
const PREVIEW_CACHE_TTL_SECONDS = 600;
/** OG tags vivem no <head>; 512KB cobrem qualquer página real sem pagar
 * o download inteiro (o guard tem o próprio teto de 5MB acima). */
const PREVIEW_MAX_BYTES = 512 * 1024;

const MAX_TITLE_LENGTH = 300;
const MAX_DESCRIPTION_LENGTH = 500;

let cacheConnection: Redis | null = null;

function getCache(): Redis | null {
  const url = process.env.REDIS_URL;
  if (!url) return null; // dev sem Redis: prévia funciona, sem cache
  cacheConnection ??= createRedisConnection(url);
  return cacheConnection;
}

function cacheKey(rawUrl: string): string {
  const digest = createHash('sha256').update(rawUrl.trim().toLowerCase()).digest('hex');
  return `link-preview:${digest}`;
}

export type LinkPreviewMeta = {
  /** URL final após redirects. */
  url: string;
  title: string | null;
  description: string | null;
  /** Absoluta, http já promovido a https (mixed content). */
  imageUrl: string | null;
  siteName: string | null;
};

/** Primeiro `content` não-vazio entre os seletores, na ordem. */
function firstContent($: ReturnType<typeof load>, selectors: string[]): string | null {
  for (const selector of selectors) {
    const value = $(selector).first().attr('content')?.trim();
    if (value) return value;
  }
  return null;
}

/** Resolve a imagem contra a URL final: relativa vira absoluta, só
 * http(s) sem credenciais, http promovido a https. */
function resolveImageUrl(raw: string | null, baseUrl: string): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.protocol === 'http:') url.protocol = 'https:';
  return url.href;
}

/**
 * Extrai os metadados de prévia do HTML: og:* primeiro, twitter:*
 * depois (title/description/image), <title>/<meta name="description">
 * como último recurso. Campos ausentes viram null (a UI degrada sem
 * imagem). Comprimentos limitados — a prévia nunca estoura o card.
 */
export function parsePreviewMeta(html: string, baseUrl: string): LinkPreviewMeta {
  const $ = load(html);
  const title = firstContent($, ['meta[property="og:title"]', 'meta[name="twitter:title"]']);
  const description = firstContent($, [
    'meta[property="og:description"]',
    'meta[name="twitter:description"]',
    'meta[name="description"]',
  ]);
  const imageUrl = resolveImageUrl(
    firstContent($, [
      'meta[property="og:image"]',
      'meta[property="og:image:secure_url"]',
      'meta[name="twitter:image"]',
      'meta[name="twitter:image:src"]',
    ]),
    baseUrl,
  );
  const siteName = firstContent($, ['meta[property="og:site_name"]']);

  let hostname: string | null = null;
  try {
    hostname = new URL(baseUrl).hostname;
  } catch {
    hostname = null;
  }

  return {
    url: baseUrl,
    title: title
      ? title.slice(0, MAX_TITLE_LENGTH)
      : $('title').first().text().trim().slice(0, MAX_TITLE_LENGTH) || null,
    description: description ? description.slice(0, MAX_DESCRIPTION_LENGTH) : null,
    imageUrl,
    siteName: siteName?.slice(0, 100) ?? hostname,
  };
}

/**
 * Prévia de um link para um tenant: cache → (miss) rate limit → guard
 * SSRF + fetch → parse. Lança FixedWindowRateLimitError e SiteFetchError
 * para a rota traduzir — o client nunca vê erro cru.
 */
export async function previewLinkForTenant(
  tenantId: string,
  rawUrl: string,
): Promise<LinkPreviewMeta> {
  const cache = getCache();
  const key = cacheKey(rawUrl);
  if (cache) {
    const cached = await cache.get(key).catch(() => null);
    if (cached) {
      try {
        return JSON.parse(cached) as LinkPreviewMeta;
      } catch {
        // cache corrompido — busca abaixo
      }
    }
  }

  await enforceFixedWindowRateLimit(
    `link-preview:${tenantId}`,
    PREVIEW_LIMIT_PER_HOUR,
    PREVIEW_WINDOW_SECONDS,
  );

  const { finalUrl, html } = await safeFetchSiteHtml(rawUrl, {
    maxBytes: PREVIEW_MAX_BYTES,
  });
  const meta = parsePreviewMeta(html, finalUrl);
  if (cache) {
    // Awaited (falha de Redis não derruba a prévia) — deixa o cache
    // determinístico para testes e para o rate limit logo abaixo.
    await cache.set(key, JSON.stringify(meta), 'EX', PREVIEW_CACHE_TTL_SECONDS).catch(() => {});
  }
  return meta;
}
