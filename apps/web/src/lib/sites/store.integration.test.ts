/**
 * Integração do store da biblioteca de sites (Fase 9): Postgres e Redis
 * reais; SÓ a porta de rede é mockada (analyzeSiteRaw → análise fixa).
 * Cobre o fluxo que faltava — link manual no cadastro, escolha de oferta
 * pós-cadastro, preservação de links manuais no rescan, isolamento de
 * tenant e a derivação de TODAS as ofertas para o seletor de campanha.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

const analyzeMock = vi.hoisted(() => ({ analyzeSiteRaw: vi.fn() }));
vi.mock('@/lib/sites/analyze', () => analyzeMock);

import {
  addManualOffer,
  chooseSiteOffer,
  createSite,
  isSafeManualUrl,
  rescanSite,
  SiteValidationError,
  toCampaignOfferOptions,
} from '@/lib/sites/store';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
const userIds: string[] = [];
let counter = 0;

/** Análise fixa: 2 produtos candidatos + metadados. */
function fixedAnalysis(url: string, productUrls: string[] = [`${url}/p/1`, `${url}/p/2`]) {
  return {
    url,
    kind: 'ECOMMERCE' as const,
    platform: null,
    title: 'Loja Teste',
    description: null,
    imageUrl: null,
    products: productUrls.map((candidate, index) => ({
      name: `Produto ${index + 1}`,
      url: candidate,
      imageUrl: null,
      priceLabel: `R$ ${10 * (index + 1)},00`,
    })),
    pages: [],
  };
}

async function makeTenant(): Promise<string> {
  counter += 1;
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'BUSINESS' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `sites-${counter}-${runId}`, name: 'Sites Tenant', planId: plan.id },
  });
  tenantIds.push(tenant.id);
  return tenant.id;
}

beforeAll(() => {
  analyzeMock.analyzeSiteRaw.mockImplementation(async (rawUrl: string) => {
    const url = new URL(rawUrl);
    const base = `${url.protocol}//${url.host}`;
    return fixedAnalysis(base, [`${base}/p/1`, `${base}/p/2`]);
  });
});

afterAll(async () => {
  await prisma.site.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('isSafeManualUrl (primeira linha anti-SSRF do link manual)', () => {
  it('aceita http/https públicos', () => {
    expect(isSafeManualUrl('https://minhaloja.com.br/produto')).toBe(true);
    expect(isSafeManualUrl('http://exemplo.com')).toBe(true);
  });

  it('recusa protocolos não-web, localhost/.local e IPv6 literal', () => {
    expect(isSafeManualUrl('ftp://exemplo.com')).toBe(false);
    expect(isSafeManualUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeManualUrl('https://localhost:3000/admin')).toBe(false);
    expect(isSafeManualUrl('http://app.local')).toBe(false);
    expect(isSafeManualUrl('https://[::1]/admin')).toBe(false);
  });

  it('recusa IPs privados/de rede interna (SSRF)', () => {
    expect(isSafeManualUrl('http://127.0.0.1:8080/segredo')).toBe(false);
    expect(isSafeManualUrl('http://10.0.0.5/admin')).toBe(false);
    expect(isSafeManualUrl('http://192.168.1.1')).toBe(false);
    expect(isSafeManualUrl('http://169.254.169.254/latest/meta-data')).toBe(false);
  });
});

describe('createSite com link manual (análise sem candidatos)', () => {
  it('manualOffer vira a oferta escolhida quando nenhuma candidata casa', async () => {
    const tenantId = await makeTenant();
    const url = `https://manual-${counter}-${runId}.example.com`;

    const site = await createSite(tenantId, {
      url,
      kind: 'COMPANY',
      offerUrl: 'https://externo.invalid/agendamento',
      manualOffer: {
        name: 'Página de agendamento',
        url: 'https://externo.invalid/agendamento',
      },
    });

    expect(site.offers).toHaveLength(1);
    expect(site.offers[0]).toMatchObject({
      kind: 'PAGE',
      name: 'Página de agendamento',
      isChosen: true,
    });
  });

  it('sem candidata escolhida e sem manual → ofertas gravadas, nenhuma escolhida', async () => {
    const tenantId = await makeTenant();
    const url = `https://sem-escolha-${counter}-${runId}.example.com`;

    const site = await createSite(tenantId, { url, kind: 'ECOMMERCE' });

    expect(site.offers).toHaveLength(2);
    expect(site.offers.every((offer) => !offer.isChosen)).toBe(true);
  });

  it('URL de oferta forjada (não veio da análise) → SiteValidationError', async () => {
    const tenantId = await makeTenant();
    const url = `https://forjada-${counter}-${runId}.example.com`;

    await expect(
      createSite(tenantId, {
        url,
        kind: 'ECOMMERCE',
        offerUrl: 'https://nao-existe-na-analise.invalid/p/999',
      }),
    ).rejects.toThrow(SiteValidationError);
  });

  it('link manual com destino interno é recusado no cadastro', async () => {
    const tenantId = await makeTenant();
    const url = `https://manual-interno-${counter}-${runId}.example.com`;

    await expect(
      createSite(tenantId, {
        url,
        kind: 'COMPANY',
        offerUrl: 'http://169.254.169.254/latest/meta-data',
        manualOffer: { name: 'x', url: 'http://169.254.169.254/latest/meta-data' },
      }),
    ).rejects.toThrow(/não permitido/);
  });
});

describe('addManualOffer e chooseSiteOffer (pós-cadastro)', () => {
  it('link manual vira destaque quando o site não tem oferta escolhida', async () => {
    const tenantId = await makeTenant();
    const site = await createSite(tenantId, {
      url: `https://pos-${counter}-${runId}.example.com`,
      kind: 'ECOMMERCE',
    });

    const added = await addManualOffer(tenantId, site.id, {
      name: 'Catálogo',
      url: 'https://externo.invalid/catalogo',
    });
    expect(added).toBe(true);

    const reloaded = await prisma.site.findUniqueOrThrow({
      where: { id: site.id },
      include: { offers: true },
    });
    expect(reloaded.offers.find((offer) => offer.name === 'Catálogo')?.isChosen).toBe(true);
  });

  it('troca o destaque entre ofertas (uma única isChosen)', async () => {
    const tenantId = await makeTenant();
    const site = await createSite(tenantId, {
      url: `https://troca-${counter}-${runId}.example.com`,
      kind: 'ECOMMERCE',
    });
    const first = site.offers[0]!;
    const second = site.offers[1]!;

    expect(await chooseSiteOffer(tenantId, site.id, first.id)).toBe(true);
    expect(await chooseSiteOffer(tenantId, site.id, second.id)).toBe(true);

    const reloaded = await prisma.site.findUniqueOrThrow({
      where: { id: site.id },
      include: { offers: true },
    });
    const chosen = reloaded.offers.filter((offer) => offer.isChosen);
    expect(chosen.map((offer) => offer.id)).toEqual([second.id]);
  });

  it('site ou oferta de OUTRO tenant → false (anti-IDOR)', async () => {
    const tenantA = await makeTenant();
    const tenantB = await makeTenant();
    const site = await createSite(tenantA, {
      url: `https://idora-${counter}-${runId}.example.com`,
      kind: 'ECOMMERCE',
    });

    expect(
      await addManualOffer(tenantB, site.id, { name: 'x', url: 'https://externo.invalid/x' }),
    ).toBe(false);
    expect(await chooseSiteOffer(tenantB, site.id, site.offers[0]!.id)).toBe(false);
    // O dono continua podendo (nada foi corrompido).
    expect(await chooseSiteOffer(tenantA, site.id, site.offers[0]!.id)).toBe(true);
  });

  it('URL bloqueada no link manual pós-cadastro → SiteValidationError', async () => {
    const tenantId = await makeTenant();
    const site = await createSite(tenantId, {
      url: `https://bloqueio-${counter}-${runId}.example.com`,
      kind: 'ECOMMERCE',
    });

    await expect(
      addManualOffer(tenantId, site.id, { name: 'x', url: 'http://10.0.0.1/admin' }),
    ).rejects.toThrow(SiteValidationError);
  });
});

describe('rescanSite preserva links manuais', () => {
  it('oferta cuja URL não veio da análise nova sobrevive (inclusive isChosen)', async () => {
    const tenantId = await makeTenant();
    const url = `https://rescan-${counter}-${runId}.example.com`;
    const site = await createSite(tenantId, {
      url,
      kind: 'ECOMMERCE',
      offerUrl: undefined,
    });
    await addManualOffer(tenantId, site.id, {
      name: 'Manual permanente',
      url: 'https://externo.invalid/manual',
    });

    // Análise nova: candidatos DIFERENTES (a manual não está entre eles).
    analyzeMock.analyzeSiteRaw.mockResolvedValueOnce(
      fixedAnalysis(url, [`${url}/p/9`, `${url}/p/10`]),
    );

    expect(await rescanSite(tenantId, site.id)).toBe(true);

    const reloaded = await prisma.site.findUniqueOrThrow({
      where: { id: site.id },
      include: { offers: true },
    });
    const manual = reloaded.offers.find((offer) => offer.name === 'Manual permanente');
    expect(manual).toBeDefined();
    expect(manual?.isChosen).toBe(true); // era o destaque e continua
    expect(reloaded.offers).toHaveLength(3); // 2 candidatas novas + 1 manual
  });

  it('ofertas DA ANÁLISE que sumiram da página são substituídas no rescan', async () => {
    const tenantId = await makeTenant();
    const url = `https://rescan-limpa-${counter}-${runId}.example.com`;
    const site = await createSite(tenantId, { url, kind: 'ECOMMERCE' });
    expect(site.offers).toHaveLength(2); // p/1 e p/2 da análise original

    // Análise nova sem candidatos: a página mudou e nada sobrevive.
    analyzeMock.analyzeSiteRaw.mockResolvedValueOnce(fixedAnalysis(url, []));

    expect(await rescanSite(tenantId, site.id)).toBe(true);
    const reloaded = await prisma.site.findUniqueOrThrow({
      where: { id: site.id },
      include: { offers: true },
    });
    expect(reloaded.offers).toHaveLength(0); // nada de manual → nada preservado
  });
});

describe('toCampaignOfferOptions (seletor de campanha)', () => {
  it('lista TODAS as ofertas — destaque primeiro, sem filtrar isChosen', async () => {
    const tenantId = await makeTenant();
    const url = `https://opcoes-${counter}-${runId}.example.com`;
    const site = await createSite(tenantId, { url, kind: 'ECOMMERCE' });
    // Destaca a SEGUNDA candidata (não a primeira da ordem de criação).
    await chooseSiteOffer(tenantId, site.id, site.offers[1]!.id);
    await addManualOffer(tenantId, site.id, { name: 'Manual', url: 'https://externo.invalid/m' });

    const reloaded = await prisma.site.findUniqueOrThrow({
      where: { id: site.id },
      include: { offers: { orderBy: { createdAt: 'asc' } } },
    });
    const options = toCampaignOfferOptions([
      {
        id: reloaded.id,
        url: reloaded.url,
        kind: reloaded.kind,
        platform: reloaded.platform,
        title: reloaded.title,
        description: reloaded.description,
        imageUrl: reloaded.imageUrl,
        createdAt: reloaded.createdAt,
        offers: reloaded.offers,
      },
    ]);

    expect(options).toHaveLength(3); // todas — não só a escolhida
    expect(options[0]!.isChosen).toBe(true);
    expect(options[0]!.id).toBe(site.offers[1]!.id);
    expect(options.filter((offer) => offer.isChosen)).toHaveLength(1);
  });
});
