// ─── Store da biblioteca de sites — Fase 9 ─────────────────────────
// Toda persistência de Site/SiteOffer passa por aqui (as server actions
// e rotas só validam sessão e chamam estas funções). Regras:
//   - análise por tenant limitada a 10/h (`site-analyze:{tenantId}`) e
//     cacheada no Redis por 10 min por sha256(url) — o fetch é caro e
//     esta é a única porta de rede para fora;
//   - a oferta escolhida entra como URL e é revalidada contra a análise
//     do SERVIDOR — o client nunca manda nome/preço/imagem forjados;
//   - todas as ofertas candidatas são gravadas (o formulário de campanha
//     pode trocar de oferta depois sem re-analisar); uma única com
//     isChosen;
//   - rescan substitui as ofertas preservando a escolha por URL;
//   - audit NUNCA carrega a URL completa (PII) — só id/kind.

import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';

import { prisma } from '@smartatende/database';

import { analyzeSiteRaw, type SiteAnalysis } from '@/lib/sites/analyze';
import { enforceFixedWindowRateLimit } from '@/lib/rate-limit-service';
import { createRedisConnection } from '@/lib/redis';

const ANALYZE_LIMIT_PER_HOUR = 10;
const ANALYZE_WINDOW_SECONDS = 3600;
const CACHE_TTL_SECONDS = 600;

let cacheConnection: Redis | null = null;

function getCache(): Redis | null {
  const url = process.env.REDIS_URL;
  if (!url) return null; // dev sem Redis: análise funciona, sem cache
  cacheConnection ??= createRedisConnection(url);
  return cacheConnection;
}

function cacheKey(rawUrl: string): string {
  const digest = createHash('sha256').update(rawUrl.trim().toLowerCase()).digest('hex');
  return `site-analysis:${digest}`;
}

export type SiteAnalysisOptions = {
  /** true = ignora o cache (rescan) — a análise nova ainda o atualiza. */
  refresh?: boolean;
};

/**
 * Analisa uma URL para um tenant: rate limit → cache → guard SSRF.
 * Lança FixedWindowRateLimitError e SiteFetchError para o caller
 * traduzir. O cache é por URL (a análise não depende do tenant).
 */
export async function analyzeSiteForTenant(
  tenantId: string,
  rawUrl: string,
  opts: SiteAnalysisOptions = {},
): Promise<SiteAnalysis> {
  await enforceFixedWindowRateLimit(
    `site-analyze:${tenantId}`,
    ANALYZE_LIMIT_PER_HOUR,
    ANALYZE_WINDOW_SECONDS,
  );

  const cache = getCache();
  const key = cacheKey(rawUrl);
  if (!opts.refresh && cache) {
    const cached = await cache.get(key).catch(() => null);
    if (cached) {
      try {
        return JSON.parse(cached) as SiteAnalysis;
      } catch {
        // cache corrompido — reanalisa abaixo
      }
    }
  }

  const analysis = await analyzeSiteRaw(rawUrl);
  if (cache) {
    cache.set(key, JSON.stringify(analysis), 'EX', CACHE_TTL_SECONDS).catch(() => {});
  }
  return analysis;
}

export type SiteWithChosenOffer = {
  id: string;
  url: string;
  kind: 'ECOMMERCE' | 'COMPANY';
  platform: string | null;
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  createdAt: Date;
  offers: Array<{
    id: string;
    kind: 'PRODUCT' | 'PAGE';
    name: string;
    url: string;
    imageUrl: string | null;
    priceLabel: string | null;
    isChosen: boolean;
  }>;
};

/** Sites do tenant com TODAS as ofertas (a escolhida vem com isChosen). */
export function listSitesWithChosenOffer(tenantId: string): Promise<SiteWithChosenOffer[]> {
  return prisma.site.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    include: { offers: { orderBy: { createdAt: 'asc' } } },
  });
}

export type CreateSiteInput = {
  url: string;
  kind: 'ECOMMERCE' | 'COMPANY';
  offerUrl?: string | undefined;
};

function offersFromAnalysis(
  analysis: SiteAnalysis,
  kind: CreateSiteInput['kind'],
  offerUrl: string | undefined,
): Array<{
  kind: 'PRODUCT' | 'PAGE';
  name: string;
  url: string;
  imageUrl: string | null;
  priceLabel: string | null;
  isChosen: boolean;
}> {
  if (kind === 'ECOMMERCE') {
    return analysis.products.map((candidate) => ({
      kind: 'PRODUCT' as const,
      name: candidate.name,
      url: candidate.url,
      imageUrl: candidate.imageUrl,
      priceLabel: candidate.priceLabel,
      isChosen: candidate.url === offerUrl,
    }));
  }
  return analysis.pages.map((candidate) => ({
    kind: 'PAGE' as const,
    name: candidate.name,
    url: candidate.url,
    imageUrl: null,
    priceLabel: null,
    isChosen: candidate.url === offerUrl,
  }));
}

/**
 * Cria o site com as ofertas candidatas da análise. Lança P2002 se a URL
 * já existe para o tenant e SiteValidationError se a oferta escolhida
 * não está entre os candidatos (client forjado/URL mudou desde a análise).
 */
export async function createSite(
  tenantId: string,
  input: CreateSiteInput,
): Promise<SiteWithChosenOffer> {
  const analysis = await analyzeSiteForTenant(tenantId, input.url);
  const offers = offersFromAnalysis(analysis, input.kind, input.offerUrl);
  if (input.offerUrl && !offers.some((offer) => offer.isChosen)) {
    throw new SiteValidationError(
      'A oferta escolhida não existe mais na página. Reanalise o site e tente de novo.',
    );
  }

  const site = await prisma.site.create({
    data: {
      tenantId,
      url: analysis.url,
      kind: input.kind,
      platform: analysis.platform,
      title: analysis.title,
      description: analysis.description,
      imageUrl: analysis.imageUrl,
      offers: { create: offers },
    },
    include: { offers: true },
  });
  return site;
}

/** Erro de validação do site (traduzido na UI) — nunca erro cru. */
export class SiteValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SiteValidationError';
  }
}

/** Re-analisa (sem cache) e substitui as ofertas, mantendo a escolhida
 * por URL quando ela ainda existe. Escopo do tenant SEMPRE. */
export async function rescanSite(tenantId: string, siteId: string): Promise<boolean> {
  const site = await prisma.site.findFirst({
    where: { id: siteId, tenantId },
    include: { offers: true },
  });
  if (!site) return false;

  const analysis = await analyzeSiteForTenant(tenantId, site.url, { refresh: true });
  const chosen = site.offers.find((offer) => offer.isChosen) ?? null;
  const offers = offersFromAnalysis(analysis, site.kind, chosen?.url ?? undefined);

  await prisma.$transaction(async (tx) => {
    await tx.siteOffer.deleteMany({ where: { siteId: site.id } });
    await tx.site.update({
      where: { id: site.id },
      data: {
        url: analysis.url,
        platform: analysis.platform,
        title: analysis.title,
        description: analysis.description,
        imageUrl: analysis.imageUrl,
        offers: { create: offers },
      },
    });
  });
  return true;
}

/** Exclui o site (ofertas em cascata; campanhas mantêm o snapshot via
 * SetNull). Escopo do tenant SEMPRE — devolve false se não achou. */
export async function deleteSite(tenantId: string, siteId: string): Promise<boolean> {
  const deleted = await prisma.site.deleteMany({ where: { id: siteId, tenantId } });
  return deleted.count > 0;
}
