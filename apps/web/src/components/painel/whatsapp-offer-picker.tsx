'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, cn } from '@smartatende/ui';
import { Globe, MessageCircle } from 'lucide-react';

import type { CampaignFormOffer } from '@/components/painel/whatsapp-campaign-form';

/**
 * Seletor de link/oferta das campanhas de WhatsApp — compartilhado entre
 * o formulário de criação e o de edição. Lista TODOS os links da
 * biblioteca (destaque com badge), busca por nome/domínio/preço, opção
 * "Sem link" (envio só com o texto) e estado vazio com CTA para Leads.
 */

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function OfferPicker({
  offers,
  value,
  onChange,
}: {
  offers: CampaignFormOffer[];
  /** '' = sem link. */
  value: string;
  onChange: (offerId: string) => void;
}) {
  const [query, setQuery] = useState('');

  const filteredOffers = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return offers;
    return offers.filter((offer) =>
      `${offer.name} ${offer.siteTitle ?? ''} ${hostOf(offer.siteUrl)} ${offer.priceLabel ?? ''}`
        .toLowerCase()
        .includes(needle),
    );
  }, [offers, query]);

  if (offers.length === 0) {
    return (
      <div className="flex flex-col items-start gap-2 rounded-xl border border-dashed border-border bg-card/40 px-4 py-6">
        <p className="text-sm text-muted-foreground">
          Nenhum link cadastrado na biblioteca — você pode enviar só o texto ou adicionar um site
          primeiro.
        </p>
        <Button
          variant="outline"
          render={
            <Link href="/painel/leads?aba=sites">
              <Globe data-icon="inline-start" aria-hidden="true" />
              Adicionar um site
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {offers.length > 6 ? (
        <div className="space-y-1">
          <label htmlFor="offer-search" className="sr-only">
            Buscar link
          </label>
          <input
            id="offer-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Buscar em ${offers.length} links cadastrados…`}
            autoComplete="off"
            className="h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </div>
      ) : null}
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">Escolha o link</legend>
        <label
          className={cn(
            'flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-sm outline-none transition-colors',
            'focus-within:ring-3 focus-within:ring-ring/50',
            value === ''
              ? 'border-primary bg-primary/8'
              : 'border-border hover:bg-sidebar-accent/60',
          )}
        >
          <input
            type="radio"
            name="offer"
            checked={value === ''}
            onChange={() => onChange('')}
            className="size-4 shrink-0 accent-primary"
          />
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted/60 ring-1 ring-border">
            <MessageCircle className="size-4 text-muted-foreground" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">Sem link</span>
            <span className="block truncate text-xs text-muted-foreground">
              Envia apenas o texto da mensagem
            </span>
          </span>
        </label>
        {filteredOffers.map((offer) => {
          const selected = offer.id === value;
          return (
            <label
              key={offer.id}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-sm outline-none transition-colors',
                'focus-within:ring-3 focus-within:ring-ring/50',
                selected
                  ? 'border-primary bg-primary/8'
                  : 'border-border hover:bg-sidebar-accent/60',
              )}
            >
              <input
                type="radio"
                name="offer"
                checked={selected}
                onChange={() => onChange(offer.id)}
                className="size-4 shrink-0 accent-primary"
              />
              {offer.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- imagem OG de host externo arbitrário (sem remotePatterns)
                <img
                  src={offer.imageUrl}
                  alt=""
                  className="size-10 shrink-0 rounded-md object-cover ring-1 ring-border"
                  onError={(event) => {
                    event.currentTarget.style.display = 'none';
                  }}
                />
              ) : (
                <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 ring-1 ring-border">
                  <Globe className="size-4 text-primary" aria-hidden="true" />
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="min-w-0 truncate font-medium">{offer.name}</span>
                  {offer.isChosen ? (
                    <Badge variant="default" className="shrink-0 px-1.5 py-0 text-[10px]">
                      Destaque
                    </Badge>
                  ) : null}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {offer.kind === 'PRODUCT' ? 'Produto' : 'Página'} · {hostOf(offer.siteUrl)}
                </span>
                {offer.priceLabel ? (
                  <span className="block truncate text-xs text-primary">{offer.priceLabel}</span>
                ) : null}
              </span>
            </label>
          );
        })}
        {filteredOffers.length === 0 ? (
          <p className="col-span-full text-xs text-muted-foreground">
            Nenhum link encontrado para “{query}”.
          </p>
        ) : null}
      </fieldset>
    </div>
  );
}
