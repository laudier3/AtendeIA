import { prisma } from '@smartatende/database';

import { ACTIVE_SUBSCRIPTION_STATUSES } from '@/lib/subscription-core';

/**
 * Loja pública (/loja/[slug]) — catálogo de PRODUTOS com foto, preço,
 * promoção, SKU, estoque e variações, com botão "Pedir pelo WhatsApp".
 * Mesmas regras do link de agendamento: exposição mínima, gate de
 * assinatura ativa e nada de dado interno. Pedidos/carrinho/Pix exigem
 * gateway (próxima fase) — aqui o pedido nasce pela conversa no WhatsApp.
 */

export type PublicVariation = { name: string; values: string[] };

export type PublicProduct = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  priceCents: number | null;
  promoPriceCents: number | null;
  imageUrl: string | null;
  stockQuantity: number | null;
  sku: string | null;
  variations: PublicVariation[];
};

export type PublicStore = {
  slug: string;
  name: string;
  accepts: boolean;
  unavailableReason: string | null;
  products: PublicProduct[];
  /** Link wa.me do número conectado (null = sem número → botão oculto). */
  whatsappHref: string | null;
};

/** Parser defensivo das variações (JSON de conteúdo do usuário). */
export function parseVariations(raw: unknown): PublicVariation[] {
  if (!Array.isArray(raw)) return [];
  const result: PublicVariation[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const { name, values } = item as { name?: unknown; values?: unknown };
    if (typeof name !== 'string' || name.trim() === '') continue;
    if (!Array.isArray(values)) continue;
    const cleaned = values.filter((value): value is string => typeof value === 'string');
    if (cleaned.length === 0) continue;
    result.push({ name: name.trim(), values: cleaned.slice(0, 30) });
    if (result.length >= 3) break;
  }
  return result;
}

const PRODUCT_SELECT = {
  id: true,
  name: true,
  description: true,
  category: true,
  priceCents: true,
  promoPriceCents: true,
  imageUrl: true,
  stockQuantity: true,
  sku: true,
  variations: true,
} as const;

/** Número para o pedido: conexão oficial ativa > número da empresa. */
async function whatsappHrefFor(
  tenantId: string,
  whatsappNumber: string | null,
): Promise<string | null> {
  const connection = await prisma.whatsAppConnection.findFirst({
    where: { tenantId, status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
    select: { phone: true, phoneNumberId: true },
  });
  let phone = whatsappNumber;
  if (connection) {
    phone = connection.phone ?? null;
    if (!phone && /^55\d{10,11}$/.test(connection.phoneNumberId)) phone = connection.phoneNumberId;
  }
  const digits = phone?.replace(/\D/g, '') ?? '';
  if (!/^55\d{10,11}$/.test(digits)) return null;
  return `https://wa.me/${digits}`;
}

/** Loja pública de um slug. null = slug inexistente. */
export async function getPublicStore(slug: string): Promise<PublicStore | null> {
  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      name: true,
      whatsappNumber: true,
      subscription: { select: { status: true } },
    },
  });
  if (!tenant) return null;

  const subscriptionActive =
    tenant.subscription !== null &&
    ACTIVE_SUBSCRIPTION_STATUSES.includes(tenant.subscription.status);
  if (!subscriptionActive) {
    return {
      slug,
      name: tenant.name,
      accepts: false,
      unavailableReason:
        'A loja desta empresa está pausada no momento. Tente de novo mais tarde ou fale direto no WhatsApp dela.',
      products: [],
      whatsappHref: await whatsappHrefFor(tenant.id, tenant.whatsappNumber),
    };
  }

  const products = await prisma.service.findMany({
    where: { tenantId: tenant.id, active: true, kind: { in: ['PRODUCT', 'BOTH'] } },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: PRODUCT_SELECT,
  });

  return {
    slug,
    name: tenant.name,
    accepts: true,
    unavailableReason: null,
    products: products.map((product) => ({
      ...product,
      variations: parseVariations(product.variations),
    })),
    whatsappHref: await whatsappHrefFor(tenant.id, tenant.whatsappNumber),
  };
}

/** Produto individual (mesma exposição da listagem). null = não existe. */
export async function getPublicProduct(
  slug: string,
  productId: string,
): Promise<{ store: PublicStore; product: PublicProduct } | null> {
  const store = await getPublicStore(slug);
  if (!store) return null;
  const product = store.products.find((item) => item.id === productId);
  if (!product) return null;
  return { store, product };
}
