/**
 * Integração da prévia de links (Feature 3): banco REAL + Redis REAL.
 * O guard SSRF é MOCKADO (nenhum fetch sai da máquina) — o parser roda
 * DE VERDADE sobre as fixtures HTML. Cobre: prévia completa (com
 * resolução de imagem relativa), cache por URL (2ª chamada não refaz o
 * fetch) e rate limit por tenant (10/h, URLs únicas para furar o cache).
 *
 * Cuidados: o cache Redis (10 min por URL) torna o consumo dos mocks
 * imprevisível entre testes — cada teste usa a SUA URL e o mock é zerado
 * em beforeEach. O rate limit é por tenant: cada teste conta.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const guardMock = vi.hoisted(() => ({ safeFetchSiteHtml: vi.fn() }));
vi.mock('@/lib/sites/ssrf-guard', () => guardMock);

import { prisma } from '@smartatende/database';
import { COMPANY_FIXTURE_HTML } from '@/lib/sites/fixtures/ecommerce';
import { previewLinkForTenant } from '@/lib/link-preview';
import { FixedWindowRateLimitError } from '@/lib/rate-limit-service';

const runId = randomUUID().slice(0, 8);

let tenantA = '';
let tenantB = ''; // virgem, só para o teste de rate limit
let planId = '';

const URL_A = `https://preview-${runId}-a.invalid/pagina`;
const URL_B = `https://preview-${runId}-b.invalid/pagina`;

beforeEach(() => {
  // Zera valores em fila (cache hit deixa Once sem consumir) e impl fixa.
  guardMock.safeFetchSiteHtml.mockReset();
});

beforeAll(async () => {
  const plan = await prisma.plan.create({
    data: {
      code: `preview-${runId}`,
      name: 'Preview Test Plan',
      priceCents: 0,
      currency: 'BRL',
      limits: {},
      active: false,
    },
  });
  planId = plan.id;

  const [a, b] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `preview-a-${runId}`, name: 'Preview Tenant A', planId },
    }),
    prisma.tenant.create({
      data: { slug: `preview-b-${runId}`, name: 'Preview Tenant B', planId },
    }),
  ]);
  tenantA = a.id;
  tenantB = b.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.plan.deleteMany({ where: { id: planId } });
  await prisma.$disconnect();
});

describe('prévia de links — integração', () => {
  it('busca via guard e parseia og:* com imagem relativa resolvida', async () => {
    guardMock.safeFetchSiteHtml.mockResolvedValueOnce({
      finalUrl: URL_A,
      html: COMPANY_FIXTURE_HTML,
    });

    const meta = await previewLinkForTenant(tenantA, URL_A);

    expect(guardMock.safeFetchSiteHtml).toHaveBeenCalledTimes(1);
    expect(guardMock.safeFetchSiteHtml).toHaveBeenCalledWith(URL_A, {
      maxBytes: 512 * 1024,
    });
    // Fixture COMPANY: og:title/description/image em /images/hero.jpg
    expect(meta.url).toBe(URL_A);
    expect(meta.title).toBe('Construtora Horizonte');
    expect(meta.description).toContain('Empreendimentos');
    expect(meta.imageUrl).toBe(new URL('/images/hero.jpg', URL_A).href);
  });

  it('cache por URL: 2ª chamada não refaz o fetch (TTL 10 min)', async () => {
    // Impl PERSISTENTE: se o cache falhar, a 2ª chamada ainda responde.
    guardMock.safeFetchSiteHtml.mockResolvedValue({
      finalUrl: URL_B,
      html: COMPANY_FIXTURE_HTML,
    });

    const first = await previewLinkForTenant(tenantA, URL_B);
    const second = await previewLinkForTenant(tenantA, URL_B);

    expect(second).toEqual(first);
    expect(guardMock.safeFetchSiteHtml).toHaveBeenCalledTimes(1);
  });

  it('rate limit por tenant: 10/h e depois estoura (URLs únicas, cache furado)', async () => {
    // URLs distintas → cada chamada é cache miss e consome cota.
    guardMock.safeFetchSiteHtml.mockResolvedValue({
      finalUrl: URL_B,
      html: COMPANY_FIXTURE_HTML,
    });
    for (let attempt = 0; attempt < 10; attempt++) {
      await previewLinkForTenant(tenantB, `${URL_B}?attempt=${attempt}`);
    }
    await expect(previewLinkForTenant(tenantB, `${URL_B}?attempt=10`)).rejects.toBeInstanceOf(
      FixedWindowRateLimitError,
    );
  });
});
