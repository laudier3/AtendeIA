'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, cn } from '@smartatende/ui';
import { Link2, Loader2, RefreshCw, Star, Trash2 } from 'lucide-react';

import {
  addManualOfferAction,
  chooseSiteOfferAction,
  deleteSiteAction,
  rescanSiteAction,
  type SiteFormState,
} from '@/app/actions/sites';
import { SiteFormDialog } from '@/components/painel/leads/site-form-dialog';
import { SITE_KIND_LABELS, SITE_PLATFORM_LABELS } from '@/components/painel/labels';

/**
 * Biblioteca de sites (aba Sites de Leads, Fase 9): lista os sites do
 * tenant com a oferta escolhida em destaque e permite reanalisar ou
 * excluir. A lista vem serializada do server (datas como string).
 */

export type SiteCardData = {
  id: string;
  url: string;
  kind: 'ECOMMERCE' | 'COMPANY';
  platform: string | null;
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  createdAt: string;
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

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** Seleção do destaque (ou link manual quando o site não tem ofertas) —
 * operações que faltavam: escolher/trocar oferta DEPOIS do cadastro e
 * cadastrar URL externa manualmente, sem depender da análise. */
function OfferManager({ site }: { site: SiteCardData }) {
  const router = useRouter();
  const chosen = site.offers.find((offer) => offer.isChosen) ?? null;
  const [selectedId, setSelectedId] = useState<string>(chosen?.id ?? site.offers[0]?.id ?? '');

  const [chooseState, choose, isChoosing] = useActionState<SiteFormState, void>(
    chooseSiteOfferAction.bind(null, site.id, selectedId),
    {},
  );
  const [manualState, manualAction, isManualPending] = useActionState<SiteFormState, FormData>(
    addManualOfferAction,
    {},
  );

  // A action revalida o path; o refresh do router aplica a lista nova.
  useEffect(() => {
    if (chooseState.ok || manualState.ok) router.refresh();
  }, [chooseState.ok, manualState.ok, router]);

  const inputClass = cn(
    'h-9 w-full rounded-lg border border-input bg-input/40 px-3 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground',
    'focus:border-primary/50 focus:ring-2 focus:ring-primary/20',
  );

  return (
    <div className="space-y-3">
      {site.offers.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-border/60 bg-card/40 p-3">
          <p className="text-xs font-medium text-foreground">
            {chosen ? 'Oferta em destaque (usada nas campanhas)' : 'Escolha a oferta em destaque'}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <select
              aria-label="Oferta em destaque"
              value={selectedId}
              onChange={(event) => setSelectedId(event.target.value)}
              className={cn(inputClass, 'flex-1')}
            >
              {site.offers.map((offer) => (
                <option key={offer.id} value={offer.id}>
                  {offer.kind === 'PRODUCT' ? '🛍' : '📄'} {offer.name}
                  {offer.priceLabel ? ` — ${offer.priceLabel}` : ''}
                  {offer.isChosen ? ' ★' : ''}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="outline"
              className="h-9 shrink-0 text-xs"
              disabled={isChoosing || selectedId === chosen?.id}
              onClick={() => choose()}
            >
              {isChoosing ? (
                <Loader2 data-icon="inline-start" aria-hidden="true" className="animate-spin" />
              ) : (
                <Star data-icon="inline-start" aria-hidden="true" />
              )}
              {isChoosing ? 'Salvando…' : 'Definir destaque'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Todas as ofertas do site aparecem no seletor da campanha — o destaque é só a
            pré-selecionada.
          </p>
          {chooseState.message ? (
            <p role="alert" className="text-xs text-muted-foreground">
              {chooseState.message}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2 rounded-lg border border-border/60 bg-card/40 p-3">
          <p className="text-xs font-medium text-foreground">Este site ainda não tem links</p>
          <p className="text-xs text-muted-foreground">
            Cadastre um link manual (produto, página ou URL externa) ou reanalise o site para
            descobrir ofertas automaticamente.
          </p>
          <form action={manualAction} className="flex flex-col gap-2">
            <input type="hidden" name="siteId" value={site.id} />
            <label htmlFor={`manual-name-${site.id}`} className="sr-only">
              Nome do link
            </label>
            <input
              id={`manual-name-${site.id}`}
              name="name"
              placeholder="Nome (ex.: Página de agendamento)"
              autoComplete="off"
              className={inputClass}
            />
            <label htmlFor={`manual-url-${site.id}`} className="sr-only">
              URL do link
            </label>
            <input
              id={`manual-url-${site.id}`}
              name="url"
              type="url"
              placeholder="https://…"
              autoComplete="off"
              className={inputClass}
            />
            <label htmlFor={`manual-price-${site.id}`} className="sr-only">
              Preço (opcional)
            </label>
            <input
              id={`manual-price-${site.id}`}
              name="priceLabel"
              placeholder="Preço (opcional, ex.: R$ 249,90)"
              autoComplete="off"
              className={inputClass}
            />
            {manualState.errors?.name ? (
              <p className="text-xs text-destructive">{manualState.errors.name[0]}</p>
            ) : null}
            {manualState.errors?.url ? (
              <p className="text-xs text-destructive">{manualState.errors.url[0]}</p>
            ) : null}
            {manualState.message ? (
              <p role="alert" className="text-xs text-muted-foreground">
                {manualState.message}
              </p>
            ) : null}
            <Button
              type="submit"
              variant="outline"
              className="h-9 text-xs"
              disabled={isManualPending}
            >
              {isManualPending ? (
                <Loader2 data-icon="inline-start" aria-hidden="true" className="animate-spin" />
              ) : (
                <Link2 data-icon="inline-start" aria-hidden="true" />
              )}
              {isManualPending ? 'Salvando…' : 'Adicionar link'}
            </Button>
          </form>
        </div>
      )}
    </div>
  );
}

function SiteCard({ site }: { site: SiteCardData }) {
  const router = useRouter();
  const [rescanState, rescan, isRescanning] = useActionState<SiteFormState, void>(
    rescanSiteAction.bind(null, site.id),
    {},
  );
  const [deleteState, remove, isDeleting] = useActionState<SiteFormState, void>(
    deleteSiteAction.bind(null, site.id),
    {},
  );

  const [refreshHandled, setRefreshHandled] = useState(false);
  if ((rescanState.ok || deleteState.ok) && !refreshHandled) setRefreshHandled(true);
  useEffect(() => {
    if (rescanState.ok || deleteState.ok) router.refresh();
  }, [rescanState.ok, deleteState.ok, router]);

  const chosen = site.offers.find((offer) => offer.isChosen) ?? null;

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card/60 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {site.title ?? hostnameOf(site.url)}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {hostnameOf(site.url)}
          </span>
        </span>
        <Badge variant="secondary">{SITE_KIND_LABELS[site.kind]}</Badge>
        {site.platform ? (
          <Badge variant="outline">
            {SITE_PLATFORM_LABELS[site.platform as keyof typeof SITE_PLATFORM_LABELS] ??
              site.platform}
          </Badge>
        ) : null}
      </div>

      {chosen ? (
        <div className="flex items-center gap-3 rounded-lg border border-primary/25 bg-primary/8 px-3 py-2">
          {chosen.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- imagem OG de host externo arbitrário (sem remotePatterns)
            <img
              src={chosen.imageUrl}
              alt=""
              className="size-10 shrink-0 rounded-md object-cover ring-1 ring-border"
              onError={(event) => {
                event.currentTarget.style.display = 'none';
              }}
            />
          ) : null}
          <span className="min-w-0 flex-1 text-sm">
            <span className="block truncate font-medium">{chosen.name}</span>
            {chosen.priceLabel ? (
              <span className="block truncate text-xs text-primary">{chosen.priceLabel}</span>
            ) : null}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {site.offers.length > 1 ? `+${site.offers.length - 1} ofertas` : 'oferta escolhida'}
          </span>
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
          Nenhuma oferta escolhida ainda — escolha uma abaixo ou cadastre um link manual.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          className={cn('h-9 text-xs', isRescanning && 'opacity-60')}
          disabled={isRescanning || isDeleting}
          onClick={() => rescan()}
        >
          {isRescanning ? (
            <Loader2 data-icon="inline-start" aria-hidden="true" className="animate-spin" />
          ) : (
            <RefreshCw data-icon="inline-start" aria-hidden="true" />
          )}
          {isRescanning ? 'Reanalisando…' : 'Reanalisar'}
        </Button>
        <Button
          variant="outline"
          className={cn('h-9 text-xs text-destructive', isDeleting && 'opacity-60')}
          disabled={isRescanning || isDeleting}
          onClick={() => remove()}
        >
          <Trash2 data-icon="inline-start" aria-hidden="true" />
          {isDeleting ? 'Excluindo…' : 'Excluir'}
        </Button>
        {rescanState.message ? (
          <span role="alert" className="text-xs text-muted-foreground">
            {rescanState.message}
          </span>
        ) : null}
        {deleteState.message ? (
          <span role="alert" className="text-xs text-muted-foreground">
            {deleteState.message}
          </span>
        ) : null}
      </div>

      <OfferManager site={site} />
    </li>
  );
}

export function SitesSection({ sites }: { sites: SiteCardData[] }) {
  return (
    <section aria-label="Biblioteca de sites">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">Biblioteca de sites</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Cadastre sua loja ou seu site para enviar ofertas e páginas nas campanhas de WhatsApp.
          </p>
        </div>
        <SiteFormDialog />
      </div>

      {sites.length === 0 ? (
        <div className="mt-4 flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
          <p className="text-sm font-medium text-foreground">Nenhum site cadastrado</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            Adicione o site da sua loja para escolher produtos para a oferta do dia, ou o site da
            sua empresa para divulgar uma página nas campanhas.
          </p>
        </div>
      ) : (
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {sites.map((site) => (
            <SiteCard key={site.id} site={site} />
          ))}
        </ul>
      )}
    </section>
  );
}
