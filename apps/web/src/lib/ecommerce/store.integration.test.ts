/**
 * Loja pública no banco REAL: exposição mínima (só produtos ativos),
 * gate de assinatura, campos de produto (sku/estoque/promo/foto) e
 * parser defensivo de variações (JSON de conteúdo do usuário).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import { getPublicStore, parseVariations } from '@/lib/ecommerce/store';

const runId = randomUUID().slice(0, 8);

let tenantId = '';
let slug = '';
let pausedSlug = '';

beforeAll(async () => {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: {
      slug: `store-${runId}`,
      name: 'Loja Teste',
      planId: plan.id,
      whatsappNumber: '+5511998887777',
    },
  });
  tenantId = tenant.id;
  slug = tenant.slug;
  await prisma.subscription.create({
    data: { tenantId, planId: plan.id, status: 'ACTIVE' },
  });
  await prisma.whatsAppConnection.create({
    data: {
      tenantId,
      phoneNumberId: '5511988887777',
      businessAccountId: '9999',
      accessTokenEncrypted: 'fake',
      verifyTokenHash: 'fake',
      status: 'ACTIVE',
      phone: '+5511988887777',
    },
  });

  await prisma.service.createMany({
    data: [
      {
        tenantId,
        name: 'Camiseta',
        kind: 'PRODUCT',
        priceCents: 9990,
        promoPriceCents: 7990,
        sku: 'CAM-001',
        stockQuantity: 12,
        imageUrl: 'https://exemplo.com/camiseta.jpg',
        variations: [{ name: 'Tamanho', values: ['P', 'M', 'G'] }],
        sortOrder: 1,
      },
      {
        tenantId,
        name: 'Consultoria',
        kind: 'SERVICE',
        priceCents: 15000,
        sortOrder: 2,
      },
      {
        tenantId,
        name: 'Produto inativo',
        kind: 'PRODUCT',
        priceCents: 500,
        active: false,
        sortOrder: 3,
      },
    ],
  });

  const paused = await prisma.tenant.create({
    data: { slug: `store-paused-${runId}`, name: 'Loja Pausada', planId: plan.id },
  });
  pausedSlug = paused.slug;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  const paused = await prisma.tenant.findUnique({ where: { slug: pausedSlug } });
  if (paused) await prisma.tenant.delete({ where: { id: paused.id } });
});

describe('getPublicStore', () => {
  it('exposição mínima: só PRODUTO ativo; serviço e inativo fora', async () => {
    const store = await getPublicStore(slug);
    expect(store).not.toBeNull();
    expect(store!.accepts).toBe(true);
    expect(store!.products.map((product) => product.name)).toEqual(['Camiseta']);
  });

  it('campos do produto chegam com variações parseadas', async () => {
    const store = await getPublicStore(slug);
    const product = store!.products[0]!;
    expect(product.sku).toBe('CAM-001');
    expect(product.stockQuantity).toBe(12);
    expect(product.priceCents).toBe(9990);
    expect(product.promoPriceCents).toBe(7990);
    expect(product.imageUrl).toBe('https://exemplo.com/camiseta.jpg');
    expect(product.variations).toEqual([{ name: 'Tamanho', values: ['P', 'M', 'G'] }]);
  });

  it('link wa.me usa o número da conexão ativa', async () => {
    const store = await getPublicStore(slug);
    expect(store!.whatsappHref).toBe('https://wa.me/5511988887777');
  });

  it('sem assinatura ativa → accepts=false com motivo em pt-BR', async () => {
    const store = await getPublicStore(pausedSlug);
    expect(store!.accepts).toBe(false);
    expect(store!.unavailableReason).toContain('pausada');
    expect(store!.products).toEqual([]);
  });

  it('slug inexistente → null', async () => {
    expect(await getPublicStore(`nada-${runId}`)).toBeNull();
  });
});

describe('parseVariations', () => {
  it('aceita o shape válido e ignora lixo', () => {
    expect(
      parseVariations([
        { name: 'Cor', values: ['Azul', 'Preto'] },
        { name: '', values: ['x'] },
        { name: 'Tamanho', values: [1, 2] },
        'lixo',
        null,
      ]),
    ).toEqual([{ name: 'Cor', values: ['Azul', 'Preto'] }]);
  });

  it('não-array → []', () => {
    expect(parseVariations(null)).toEqual([]);
    expect(parseVariations({ name: 'X', values: ['a'] })).toEqual([]);
  });
});
