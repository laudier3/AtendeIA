/**
 * Integração da biblioteca de sites (Fase 9): banco REAL + Redis REAL.
 * O guard SSRF é MOCKADO (nenhum fetch sai da máquina) — o analyzer
 * heurístico roda DE VERDADE sobre as fixtures HTML. Cobre: criação com
 * oferta validada contra a análise (client forjado rejeitado), URL única
 * por tenant, isChosen único, rescan substituindo ofertas (preservando a
 * escolhida por URL), delete tenant-scoped e rate limit de análise.
 *
 * Cuidados: o cache Redis (10 min por URL) torna o consumo dos mocks
 * imprevisível entre testes — cada teste usa a SUA URL e o mock é zerado
 * em beforeEach. O rate limit é por tenant (10/h): cada teste conta.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const guardMock = vi.hoisted(() => ({ safeFetchSiteHtml: vi.fn() }));
vi.mock('@/lib/sites/ssrf-guard', () => guardMock);

import { prisma } from '@smartatende/database';
import { COMPANY_FIXTURE_HTML, ECOMMERCE_FIXTURE_HTML } from '@/lib/sites/fixtures/ecommerce';
import { FixedWindowRateLimitError } from '@/lib/rate-limit-service';
import {
  analyzeSiteForTenant,
  createSite,
  deleteSite,
  listSitesWithChosenOffer,
  rescanSite,
  SiteValidationError,
} from '@/lib/sites/store';

const runId = randomUUID().slice(0, 8);

let tenantA = '';
let tenantB = '';
let tenantC = ''; // virgem, só para o teste de rate limit
let planId = '';

function fixtureHtml(products: Array<{ name: string; url: string; price: string }>): string {
  const items = products
    .map(
      (product, index) => `{
        "@type": "ListItem",
        "position": ${index + 1},
        "item": {
          "@type": "Product",
          "name": "${product.name}",
          "url": "${product.url}",
          "image": "/images/${index}.jpg",
          "offers": { "@type": "Offer", "price": "${product.price}", "priceCurrency": "BRL" }
        }
      }`,
    )
    .join(',');
  return `<!doctype html><html><head><title>Loja ${runId}</title>
<script type="application/ld+json">
{ "@context": "https://schema.org", "@type": "ItemList", "itemListElement": [${items}] }
</script></head><body></body></html>`;
}

const URL_A = `https://loja-${runId}-a.invalid/`;
const URL_B = `https://loja-${runId}-b.invalid/`;
const URL_C = `https://loja-${runId}-c.invalid/`;
const URL_D = `https://loja-${runId}-d.invalid/`;

beforeEach(() => {
  // Zera valores em fila (cache hit deixa Once sem consumir) e impl fixa.
  guardMock.safeFetchSiteHtml.mockReset();
});

/** Uma análise fake (URL fixa do teste — o cache real fica por URL). */
function mockAnalysis(url: string, html: string): void {
  guardMock.safeFetchSiteHtml.mockResolvedValueOnce({ finalUrl: url, html });
}

beforeAll(async () => {
  const plan = await prisma.plan.create({
    data: {
      code: `sites-${runId}`,
      name: 'Sites Test Plan',
      priceCents: 0,
      currency: 'BRL',
      limits: {},
      active: false,
    },
  });
  planId = plan.id;

  for (const [slug, holder] of [
    [`sites-a-${runId}`, 'A'] as const,
    [`sites-b-${runId}`, 'B'] as const,
    [`sites-c-${runId}`, 'C'] as const,
  ]) {
    const tenant = await prisma.tenant.create({
      data: { slug, name: `Sites Tenant ${holder}`, planId },
    });
    if (holder === 'A') tenantA = tenant.id;
    else if (holder === 'B') tenantB = tenant.id;
    else tenantC = tenant.id;
  }
});

afterAll(async () => {
  await prisma.site.deleteMany({ where: { tenantId: { in: [tenantA, tenantB, tenantC] } } }); // cascata em ofertas
  await prisma.auditLog.deleteMany({ where: { tenantId: { in: [tenantA, tenantB, tenantC] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB, tenantC] } } });
  await prisma.plan.deleteMany({ where: { id: planId } });
  await prisma.$disconnect();
});

describe('biblioteca de sites — integração', () => {
  it('cria site ECOMMERCE com ofertas da análise e escolhida única', async () => {
    mockAnalysis(URL_A, ECOMMERCE_FIXTURE_HTML);
    const site = await createSite(tenantA, {
      url: URL_A,
      kind: 'ECOMMERCE',
      offerUrl: `${URL_A}products/camiseta-algodao-premium`,
    });

    expect(site.kind).toBe('ECOMMERCE');
    expect(site.url).toBe(URL_A);
    expect(site.offers).toHaveLength(2);
    expect(site.offers.filter((offer) => offer.isChosen)).toHaveLength(1);
    const chosen = site.offers.find((offer) => offer.isChosen);
    expect(chosen?.name).toBe('Camiseta Algodão Premium');
    expect(chosen?.priceLabel).toBe('R$ 79,90');
  });

  it('rejeita oferta forjada (não está na análise do servidor) sem persistir', async () => {
    mockAnalysis(URL_B, ECOMMERCE_FIXTURE_HTML);
    await expect(
      createSite(tenantA, { url: URL_B, kind: 'ECOMMERCE', offerUrl: 'https://forjada.invalid/x' }),
    ).rejects.toBeInstanceOf(SiteValidationError);
    expect(await prisma.site.count({ where: { tenantId: tenantA, url: URL_B } })).toBe(0);
  });

  it('URL duplicada por tenant → P2002 (única) sem nova linha', async () => {
    mockAnalysis(URL_A, ECOMMERCE_FIXTURE_HTML);
    await expect(createSite(tenantA, { url: URL_A, kind: 'ECOMMERCE' })).rejects.toMatchObject({
      code: 'P2002',
    });
    expect(await prisma.site.count({ where: { tenantId: tenantA, url: URL_A } })).toBe(1);
  });

  it('listSitesWithChosenOffer devolve só sites do tenant com ofertas', async () => {
    mockAnalysis(URL_D, COMPANY_FIXTURE_HTML);
    await createSite(tenantB, { url: URL_D, kind: 'COMPANY', offerUrl: `${URL_D}contato` });

    const listA = await listSitesWithChosenOffer(tenantA);
    const listB = await listSitesWithChosenOffer(tenantB);
    expect(listA.map((site) => site.url)).toEqual([URL_A]);
    expect(listB.map((site) => site.url)).toEqual([URL_D]);
    expect(listB[0]?.offers.some((offer) => offer.isChosen && offer.name === 'Contato')).toBe(true);
  });

  it('rescan substitui ofertas e preserva a escolhida por URL', async () => {
    // Novo conjunto: só a camiseta — a escolhida (tênis) some.
    mockAnalysis(
      URL_A,
      fixtureHtml([{ name: 'Camiseta Nova', url: '/products/camiseta-nova', price: '99.90' }]),
    );
    const rescanned = await rescanSite(tenantA, (await listSitesWithChosenOffer(tenantA))[0]!.id);
    expect(rescanned).toBe(true);
    const after = (await listSitesWithChosenOffer(tenantA))[0]!;
    expect(after.offers).toHaveLength(1);
    expect(after.offers[0]?.name).toBe('Camiseta Nova');
    expect(after.offers.some((offer) => offer.isChosen)).toBe(false);
  });

  it('delete é tenant-scoped: site de outro tenant não é tocado', async () => {
    const siteB = (await listSitesWithChosenOffer(tenantB))[0]!;
    expect(await deleteSite(tenantA, siteB.id)).toBe(false);
    expect(await prisma.site.count({ where: { id: siteB.id } })).toBe(1);

    expect(await deleteSite(tenantB, siteB.id)).toBe(true);
    expect(await prisma.site.count({ where: { id: siteB.id } })).toBe(0);
  });

  it('análise por tenant: 10 análises distintas/h e depois estoura (rate limit real)', async () => {
    // Contrato atual (store.ts): cache ANTES do rate limit — hits de
    // cache não consomem a cota. Para exercer a porta de rede, cada
    // tentativa usa uma URL distinta (busta o cache por URL); o limite é
    // por TENANT, então todas contam no mesmo balde.
    guardMock.safeFetchSiteHtml.mockResolvedValue({
      finalUrl: URL_C,
      html: ECOMMERCE_FIXTURE_HTML,
    });
    for (let attempt = 0; attempt < 10; attempt++) {
      await analyzeSiteForTenant(tenantC, `${URL_C}?attempt=${attempt}`);
    }
    await expect(analyzeSiteForTenant(tenantC, `${URL_C}?attempt=11`)).rejects.toBeInstanceOf(
      FixedWindowRateLimitError,
    );
  });
});
