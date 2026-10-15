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
//   - rescan substitui as ofertas da análise preservando a escolha por
//     URL; ofertas MANUAIS (isManual, cadastradas pelo dono) sobrevivem;
//   - audit NUNCA carrega a URL completa (PII) — só id/kind.

import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';

import { prisma } from '@smartatende/database';

import { analyzeSiteRaw, type SiteAnalysis } from '@/lib/sites/analyze';
import { isBlockedIp } from '@/lib/sites/ssrf-guard';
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
 * Analisa uma URL para um tenant: cache → (cache miss) rate limit → guard
 * SSRF. Lança FixedWindowRateLimitError e SiteFetchError para o caller
 * traduzir. O cache é por URL (a análise não depende do tenant) e hits de
 * cache NÃO consomem a cota — o rate limit protege a PORTA DE REDE, não
 * o cálculo (um save reutiliza a análise do dialog via cache e não conta
 * como 2ª análise).
 */
export async function analyzeSiteForTenant(
  tenantId: string,
  rawUrl: string,
  opts: SiteAnalysisOptions = {},
): Promise<SiteAnalysis> {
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

  await enforceFixedWindowRateLimit(
    `site-analyze:${tenantId}`,
    ANALYZE_LIMIT_PER_HOUR,
    ANALYZE_WINDOW_SECONDS,
  );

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

export type CampaignOfferOption = {
  id: string;
  siteId: string;
  siteUrl: string;
  siteTitle: string | null;
  kind: 'PRODUCT' | 'PAGE';
  name: string;
  imageUrl: string | null;
  priceLabel: string | null;
  isChosen: boolean;
};

/** Todos os links da biblioteca prontos para o seletor de campanha:
 * destaque primeiro (pré-seleção), SEM filtrar isChosen — todo link
 * cadastrado é vinculável (o bug original listava só o destaque). */
export function toCampaignOfferOptions(sites: SiteWithChosenOffer[]): CampaignOfferOption[] {
  return sites
    .flatMap((site) =>
      site.offers.map((offer) => ({
        id: offer.id,
        siteId: site.id,
        siteUrl: site.url,
        siteTitle: site.title,
        kind: offer.kind,
        name: offer.name,
        imageUrl: offer.imageUrl,
        priceLabel: offer.priceLabel,
        isChosen: offer.isChosen,
      })),
    )
    .sort((a, b) => Number(b.isChosen) - Number(a.isChosen));
}

export type CreateSiteInput = {
  url: string;
  kind: 'ECOMMERCE' | 'COMPANY';
  offerUrl?: string | undefined;
  /** Link manual (quando a análise não acha candidatos): oferta PAGE
   * criada pelo dono — o site nunca fica invinculável. */
  manualOffer?: { name: string; url: string; priceLabel?: string | undefined } | undefined;
};

/** URL segura para um link MANUAL salvo pelo dono: http/https e destino
 * não-interno (primeira linha anti-SSRF — o fetch de prévia/analise usa
 * o guard completo com resolução DNS). */
export function isSafeManualUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
  if (host.includes(':')) return false; // IPv6 literal — recusa (nunca público válido p/ link)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return !isBlockedIp(host);
  return true;
}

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
 * Link manual (manualOffer): entra como oferta PAGE extra — escolhida
 * quando nenhuma candidata casa com offerUrl.
 */
export async function createSite(
  tenantId: string,
  input: CreateSiteInput,
): Promise<SiteWithChosenOffer> {
  const analysis = await analyzeSiteForTenant(tenantId, input.url);
  const offers = offersFromAnalysis(analysis, input.kind, input.offerUrl);

  let manualOffer: {
    kind: 'PAGE';
    name: string;
    url: string;
    imageUrl: null;
    priceLabel: string | null;
    isChosen: boolean;
    isManual: boolean;
  } | null = null;
  if (input.manualOffer) {
    if (!isSafeManualUrl(input.manualOffer.url)) {
      throw new SiteValidationError(
        'O link informado é inválido ou aponta para um destino não permitido.',
      );
    }
    manualOffer = {
      kind: 'PAGE',
      name: input.manualOffer.name.trim(),
      url: input.manualOffer.url.trim(),
      imageUrl: null,
      priceLabel: input.manualOffer.priceLabel?.trim() || null,
      isChosen: false,
      isManual: true,
    };
  }

  if (input.offerUrl && !offers.some((offer) => offer.isChosen)) {
    if (!manualOffer || manualOffer.url !== input.offerUrl) {
      throw new SiteValidationError(
        'A oferta escolhida não existe mais na página. Reanalise o site e tente de novo.',
      );
    }
    // O dono escolheu o próprio link manual no dialog — ele vira a oferta.
    manualOffer.isChosen = true;
  }
  if (!offers.some((offer) => offer.isChosen) && manualOffer) {
    // Sem candidato escolhido e com link manual: o manual é o destaque.
    manualOffer.isChosen = true;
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
      offers: { create: [...offers, ...(manualOffer ? [manualOffer] : [])] },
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
 * por URL quando ela ainda existe — e preservando ofertas cuja URL não
 * veio da análise (links MANUAIS do dono, que nunca devem sumir num
 * rescan). Escopo do tenant SEMPRE. */
export async function rescanSite(tenantId: string, siteId: string): Promise<boolean> {
  const site = await prisma.site.findFirst({
    where: { id: siteId, tenantId },
    include: { offers: true },
  });
  if (!site) return false;

  const analysis = await analyzeSiteForTenant(tenantId, site.url, { refresh: true });
  const chosen = site.offers.find((offer) => offer.isChosen) ?? null;
  const offers = offersFromAnalysis(analysis, site.kind, chosen?.url ?? undefined);

  // Só ofertas MANUAIS (isManual — cadastradas pelo dono) sobrevivem ao
  // rescan; as da análise antiga são substituídas quando somem da página
  // (é o propósito do rescan). A escolhida manual continua escolhida —
  // mas se a URL dela reaparece como candidata, a da análise assume.
  const candidateUrls = new Set(offers.map((offer) => offer.url));
  const manualOffers = site.offers
    .filter((offer) => offer.isManual && !candidateUrls.has(offer.url))
    .map((offer) => ({
      kind: offer.kind,
      name: offer.name,
      url: offer.url,
      imageUrl: offer.imageUrl,
      priceLabel: offer.priceLabel,
      isChosen: offer.isChosen,
      isManual: true,
    }));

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
        offers: { create: [...offers, ...manualOffers] },
      },
    });
  });
  return true;
}

/** Marca uma oferta candidata como a escolhida do site (uma única por
 * site). Escopo do tenant SEMPRE — devolve false se site/oferta não
 * pertencem ao tenant. */
export async function chooseSiteOffer(
  tenantId: string,
  siteId: string,
  offerId: string,
): Promise<boolean> {
  const offer = await prisma.siteOffer.findFirst({
    where: { id: offerId, site: { id: siteId, tenantId } },
    select: { id: true },
  });
  if (!offer) return false;

  await prisma.$transaction([
    prisma.siteOffer.updateMany({
      where: { siteId, site: { tenantId } },
      data: { isChosen: false },
    }),
    prisma.siteOffer.update({ where: { id: offer.id }, data: { isChosen: true } }),
  ]);
  return true;
}

export type AddManualOfferInput = {
  name: string;
  url: string;
  priceLabel?: string | undefined;
};

/** Adiciona um link manual (produto/página/URL externa) a um site salvo.
 * Vira o destaque quando o site ainda não tem oferta escolhida — assim o
 * link fica imediatamente disponível nas campanhas. Escopo do tenant
 * SEMPRE; devolve false se o site não pertence ao tenant. */
export async function addManualOffer(
  tenantId: string,
  siteId: string,
  input: AddManualOfferInput,
): Promise<boolean> {
  if (!isSafeManualUrl(input.url)) {
    throw new SiteValidationError(
      'O link informado é inválido ou aponta para um destino não permitido.',
    );
  }
  const site = await prisma.site.findFirst({
    where: { id: siteId, tenantId },
    select: { id: true, offers: { select: { isChosen: true } } },
  });
  if (!site) return false;

  const hasChosen = site.offers.some((offer) => offer.isChosen);
  await prisma.siteOffer.create({
    data: {
      siteId: site.id,
      kind: 'PAGE',
      name: input.name.trim(),
      url: input.url.trim(),
      imageUrl: null,
      priceLabel: input.priceLabel?.trim() || null,
      isChosen: !hasChosen,
      isManual: true,
    },
  });
  return true;
}

/** Exclui o site (ofertas em cascata; campanhas mantêm o snapshot via
 * SetNull). Escopo do tenant SEMPRE — devolve false se não achou. */
export async function deleteSite(tenantId: string, siteId: string): Promise<boolean> {
  const deleted = await prisma.site.deleteMany({ where: { id: siteId, tenantId } });
  return deleted.count > 0;
}
