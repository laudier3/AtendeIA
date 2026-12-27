import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { MessageCircle } from 'lucide-react';

import { OfflineBanner } from '@/components/shared/offline-banner';
import { formatPrice } from '@/lib/format';
import { getPublicProduct } from '@/lib/ecommerce/store';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string; productId: string }>;
}): Promise<Metadata> {
  const { slug, productId } = await params;
  const found = await getPublicProduct(slug, productId);
  if (!found) return { title: 'Produto não encontrado' };
  return { title: `${found.product.name} — ${found.store.name}`, robots: { index: false } };
}

/** Página pública do produto: foto, preço/promoção, estoque, variações e
 * botão "Pedir pelo WhatsApp" (o pedido nasce na conversa). */
export default async function PublicProductPage({
  params,
}: {
  params: Promise<{ slug: string; productId: string }>;
}) {
  const { slug, productId } = await params;
  const found = await getPublicProduct(slug, productId);
  if (!found) notFound();
  const { store, product } = found;

  const orderText = encodeURIComponent(
    `Olá! Quero pedir: ${product.name}${product.sku ? ` (SKU ${product.sku})` : ''}.`,
  );

  return (
    <main className="flex min-h-dvh flex-col items-center bg-background px-4 py-6">
      <OfflineBanner />
      <div className="w-full max-w-md">
        <a
          href={`/loja/${slug}`}
          className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-primary"
        >
          ← Voltar para a loja
        </a>

        {product.imageUrl ? (
          <img
            src={product.imageUrl}
            alt={product.name}
            className="aspect-square w-full rounded-2xl border border-border/70 object-cover"
          />
        ) : (
          <div className="flex aspect-square w-full items-center justify-center rounded-2xl border border-border/70 bg-muted text-6xl">
            🛍️
          </div>
        )}

        <div className="mt-4 space-y-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight">{product.name}</h1>
            {product.sku ? (
              <p className="mt-0.5 text-xs text-muted-foreground">SKU {product.sku}</p>
            ) : null}
          </div>

          {product.promoPriceCents !== null && product.promoPriceCents > 0 ? (
            <p className="text-lg">
              <span className="font-bold text-primary">{formatPrice(product.promoPriceCents)}</span>{' '}
              <span className="text-sm text-muted-foreground line-through">
                {product.priceCents !== null ? formatPrice(product.priceCents) : ''}
              </span>
            </p>
          ) : (
            <p className="text-lg font-bold text-primary">
              {product.priceCents !== null ? formatPrice(product.priceCents) : 'sob consulta'}
            </p>
          )}

          {product.stockQuantity !== null ? (
            <p
              className={
                product.stockQuantity === 0
                  ? 'text-sm font-medium text-destructive'
                  : 'text-sm text-muted-foreground'
              }
            >
              {product.stockQuantity === 0
                ? 'Esgotado'
                : `${product.stockQuantity} unidade(s) em estoque`}
            </p>
          ) : null}

          {product.variations.map((variation) => (
            <div key={variation.name}>
              <p className="text-xs font-medium text-muted-foreground">{variation.name}</p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {variation.values.map((value) => (
                  <span
                    key={value}
                    className="rounded-lg border border-border/70 bg-card px-3 py-1.5 text-sm"
                  >
                    {value}
                  </span>
                ))}
              </div>
            </div>
          ))}

          {product.description ? (
            <p className="text-sm leading-relaxed text-muted-foreground">{product.description}</p>
          ) : null}

          {store.whatsappHref && product.stockQuantity !== 0 ? (
            <a
              href={`${store.whatsappHref}?text=${orderText}`}
              target="_blank"
              rel="noopener noreferrer"
              className="fixed inset-x-4 bottom-4 z-10 mx-auto flex h-12 max-w-md items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground shadow-lg"
            >
              <MessageCircle className="size-5" aria-hidden="true" />
              Pedir pelo WhatsApp
            </a>
          ) : null}
        </div>

        <footer className="mt-10 pb-16 text-center text-[11px] text-muted-foreground">
          Loja online fornecida por{' '}
          <a
            href="https://smartatende.com"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-primary"
          >
            smartatende.com
          </a>
        </footer>
      </div>
    </main>
  );
}
