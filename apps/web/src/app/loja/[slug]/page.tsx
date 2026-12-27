import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { MessageCircle } from 'lucide-react';

import { OfflineBanner } from '@/components/shared/offline-banner';
import { formatPrice } from '@/lib/format';
import { getPublicStore } from '@/lib/ecommerce/store';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const store = await getPublicStore(slug);
  if (!store) return { title: 'Loja não encontrada' };
  return { title: `Loja de ${store.name}`, robots: { index: false } };
}

/**
 * Loja pública por empresa (/loja/[slug]) — catálogo mobile-first com
 * foto, preço (promoção riscada), estoque e variações. O pedido nasce
 * pelo WhatsApp (wa.me) — carrinho e Pix chegam com gateway de pagamento
 * (próxima fase); aqui não prometemos o que não existe.
 */
export default async function PublicStorePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const store = await getPublicStore(slug);
  if (!store) notFound();

  return (
    <main className="flex min-h-dvh flex-col items-center bg-background px-4 py-6">
      <OfflineBanner />
      <div className="w-full max-w-md">
        <header className="mb-5 text-center">
          <h1 className="text-xl font-bold tracking-tight">{store.name}</h1>
          <p className="mt-1 text-sm text-muted-foreground">Loja online</p>
        </header>

        {!store.accepts ? (
          <div className="rounded-2xl border border-border/70 bg-card p-6 text-center">
            <p className="text-sm text-muted-foreground">{store.unavailableReason}</p>
          </div>
        ) : store.products.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 p-8 text-center text-sm text-muted-foreground">
            A loja ainda não tem produtos publicados. Volte em breve!
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-3">
            {store.products.map((product) => (
              <li key={product.id}>
                <a
                  href={`/loja/${store.slug}/produto/${product.id}`}
                  className="block overflow-hidden rounded-2xl border border-border/70 bg-card transition-colors hover:border-primary/50"
                >
                  {product.imageUrl ? (
                    <img
                      src={product.imageUrl}
                      alt={product.name}
                      className="aspect-square w-full object-cover"
                    />
                  ) : (
                    <div className="flex aspect-square w-full items-center justify-center bg-muted text-3xl">
                      🛍️
                    </div>
                  )}
                  <div className="space-y-1 p-3">
                    <p className="line-clamp-2 min-h-10 text-sm font-medium leading-tight">
                      {product.name}
                    </p>
                    {product.promoPriceCents !== null && product.promoPriceCents > 0 ? (
                      <p className="text-sm">
                        <span className="font-bold text-primary">
                          {formatPrice(product.promoPriceCents)}
                        </span>{' '}
                        <span className="text-xs text-muted-foreground line-through">
                          {product.priceCents !== null ? formatPrice(product.priceCents) : ''}
                        </span>
                      </p>
                    ) : (
                      <p className="text-sm font-bold text-primary">
                        {product.priceCents !== null
                          ? formatPrice(product.priceCents)
                          : 'sob consulta'}
                      </p>
                    )}
                    {product.stockQuantity === 0 ? (
                      <p className="text-xs font-medium text-destructive">Esgotado</p>
                    ) : null}
                  </div>
                </a>
              </li>
            ))}
          </ul>
        )}

        {store.whatsappHref ? (
          <a
            href={`${store.whatsappHref}?text=${encodeURIComponent('Olá! Vim da loja de vocês e quero fazer um pedido.')}`}
            target="_blank"
            rel="noopener noreferrer"
            className="fixed inset-x-4 bottom-4 z-10 mx-auto flex h-12 max-w-md items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground shadow-lg"
          >
            <MessageCircle className="size-5" aria-hidden="true" />
            Falar no WhatsApp
          </a>
        ) : null}

        <footer className="mt-8 pb-16 text-center text-[11px] text-muted-foreground">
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
