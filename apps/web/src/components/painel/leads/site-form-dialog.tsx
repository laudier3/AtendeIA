'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog } from '@base-ui/react/dialog';
import { Badge, Button, cn } from '@smartatende/ui';
import { Globe, Loader2 } from 'lucide-react';

import { createSiteAction, type SiteFormState } from '@/app/actions/sites';
import { FormMessage } from '@/components/auth/fields';
import { EmojiPicker, useEmojiInsert } from '@/components/painel/emoji-picker';
import { SITE_KIND_LABELS, SITE_PLATFORM_LABELS } from '@/components/painel/labels';

/**
 * Dialog "Adicionar site" (Fase 9): URL → análise no servidor (guard
 * SSRF + rate limit) → preview com as ofertas candidatas → escolha da
 * oferta + override do tipo → salvar na biblioteca. O client só manda
 * url/kind/offerUrl — os dados da oferta vêm da análise do servidor —
 * e, quando a análise não acha candidatos, um link manual
 * (manualOfferName/Url/Price) que entra como oferta PAGE escolhida.
 */

type OfferCandidate = {
  name: string;
  url: string;
  imageUrl: string | null;
  priceLabel?: string | null;
};

type SiteAnalysis = {
  url: string;
  kind: 'ECOMMERCE' | 'COMPANY';
  platform: string | null;
  title: string | null;
  description: string | null;
  products: OfferCandidate[];
  pages: OfferCandidate[];
};

export function SiteFormDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [state, action, isPending] = useActionState<SiteFormState, FormData>(createSiteAction, {});

  const [url, setUrl] = useState('');
  const [analysis, setAnalysis] = useState<SiteAnalysis | null>(null);
  const [kind, setKind] = useState<'ECOMMERCE' | 'COMPANY'>('ECOMMERCE');
  const [offerUrl, setOfferUrl] = useState<string>('');
  const [analyzing, setAnalyzing] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  // Link manual (quando a análise não acha candidatos): o site entra na
  // biblioteca com uma oferta PAGE do próprio dono — nunca fica invinculável.
  const [manualName, setManualName] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [manualPrice, setManualPrice] = useState('');

  const insertManualNameEmoji = useEmojiInsert('manual-name', manualName, setManualName);

  // Reset ao abrir: nada da análise anterior vaza para o próximo site.
  const [wasClosed, setWasClosed] = useState(true);
  if (!open && !wasClosed) {
    setWasClosed(true);
    setUrl('');
    setAnalysis(null);
    setOfferUrl('');
    setApiError(null);
  }
  if (open && wasClosed) setWasClosed(false);

  // Sucesso → fecha e re-renderiza a biblioteca. O gatilho é a transição
  // isPending true→false de CADA submit: `state.ok` sozinho não serve —
  // no 2º envio seguido ok→ok não muda de valor e o dialog ficaria aberto
  // com a página inerte (bug do latch lastOk).
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !isPending && state.ok) {
      setOpen(false);
      router.refresh();
    }
    wasPending.current = isPending;
  }, [isPending, state.ok, router]);

  const candidates: OfferCandidate[] = analysis
    ? kind === 'ECOMMERCE'
      ? analysis.products
      : analysis.pages
    : [];

  async function handleAnalyze(): Promise<void> {
    setApiError(null);
    setAnalysis(null);
    setAnalyzing(true);
    try {
      const response = await fetch('/api/painel/sites/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const payload = (await response.json()) as SiteAnalysis & { error?: string };
      if (!response.ok) {
        setApiError(payload.error ?? 'Não foi possível analisar o site.');
        return;
      }
      setAnalysis(payload);
      setKind(payload.kind);
      const preferred = payload.kind === 'ECOMMERCE' ? payload.products[0] : payload.pages[0];
      setOfferUrl(preferred?.url ?? '');
    } catch {
      setApiError('Não foi possível analisar o site. Tente de novo.');
    } finally {
      setAnalyzing(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        render={
          <Button variant="outline">
            <Globe data-icon="inline-start" aria-hidden="true" />
            Adicionar site
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(92vw,34rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-lg font-bold tracking-tight">
                Adicionar site
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                Cole a URL da sua loja ou do seu site para usar nas campanhas de WhatsApp.
              </Dialog.Description>
            </div>
          </div>

          <div className="mt-4 flex gap-2">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">URL do site</span>
              <input
                type="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://minhaloja.com.br"
                className="h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            </label>
            <Button
              type="button"
              variant="outline"
              className="h-10 shrink-0"
              onClick={handleAnalyze}
              disabled={analyzing || url.trim() === ''}
            >
              {analyzing ? (
                <Loader2 data-icon="inline-start" aria-hidden="true" className="animate-spin" />
              ) : (
                <Globe data-icon="inline-start" aria-hidden="true" />
              )}
              {analyzing ? 'Analisando…' : 'Analisar'}
            </Button>
          </div>

          {apiError ? (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {apiError}
            </p>
          ) : null}

          {analysis ? (
            <div className="mt-4 space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant="secondary">{SITE_KIND_LABELS[analysis.kind]}</Badge>
                {analysis.platform ? (
                  <Badge variant="outline">
                    {SITE_PLATFORM_LABELS[analysis.platform as keyof typeof SITE_PLATFORM_LABELS] ??
                      analysis.platform}
                  </Badge>
                ) : null}
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {analysis.title ?? analysis.url}
                </span>
              </div>

              <form action={action} className="flex flex-col gap-4" noValidate>
                <input type="hidden" name="url" value={url} />
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="offerUrl" value={offerUrl} />
                <input type="hidden" name="manualOfferName" value={manualName} />
                <input type="hidden" name="manualOfferUrl" value={manualUrl} />
                <input type="hidden" name="manualOfferPrice" value={manualPrice} />

                <div className="space-y-2">
                  <label htmlFor="site-kind" className="block text-sm font-medium">
                    Tipo de site
                  </label>
                  <select
                    id="site-kind"
                    value={kind}
                    onChange={(event) => {
                      const next = event.target.value as 'ECOMMERCE' | 'COMPANY';
                      setKind(next);
                      const preferred =
                        next === 'ECOMMERCE' ? analysis.products[0] : analysis.pages[0];
                      setOfferUrl(preferred?.url ?? '');
                    }}
                    className="h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <option value="ECOMMERCE">Ecommerce (oferta de produto)</option>
                    <option value="COMPANY">Empresa (página de anúncio)</option>
                  </select>
                  <p className="text-xs text-muted-foreground">
                    {kind === 'ECOMMERCE'
                      ? 'Escolha o produto que vai virar a oferta do dia nas suas campanhas.'
                      : 'Escolha a página do site que vai divulgar nas suas campanhas.'}
                  </p>
                </div>

                {candidates.length > 0 ? (
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">
                      {kind === 'ECOMMERCE' ? 'Produtos encontrados' : 'Páginas encontradas'}
                    </legend>
                    <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                      {candidates.map((candidate) => {
                        const selected = offerUrl === candidate.url;
                        return (
                          <label
                            key={candidate.url}
                            className={cn(
                              'flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-sm outline-none transition-colors',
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
                              onChange={() => setOfferUrl(candidate.url)}
                              className="size-4 shrink-0 accent-primary"
                            />
                            {candidate.imageUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element -- imagem OG de host externo arbitrário (sem remotePatterns)
                              <img
                                src={candidate.imageUrl}
                                alt=""
                                className="size-9 shrink-0 rounded-md object-cover ring-1 ring-border"
                                onError={(event) => {
                                  event.currentTarget.style.display = 'none';
                                }}
                              />
                            ) : null}
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium">{candidate.name}</span>
                              {candidate.priceLabel ? (
                                <span className="block truncate text-xs text-primary">
                                  {candidate.priceLabel}
                                </span>
                              ) : null}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                ) : (
                  <div className="space-y-2 rounded-lg border border-dashed border-border px-3 py-3">
                    <p className="text-xs text-muted-foreground">
                      Nenhuma {kind === 'ECOMMERCE' ? 'produto' : 'página'} encontrada nesta página.
                      Você pode cadastrar um link manual agora (ele já entra como oferta escolhida)
                      ou salvar o site e adicionar depois.
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="manual-name" className="block text-xs font-medium">
                            Nome do link
                          </label>
                          <EmojiPicker onPick={insertManualNameEmoji} />
                        </div>
                        <input
                          id="manual-name"
                          type="text"
                          value={manualName}
                          onChange={(event) => setManualName(event.target.value)}
                          placeholder="Ex.: Página de agendamento"
                          autoComplete="off"
                          className="h-9 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                        />
                      </div>
                      <div className="space-y-1">
                        <label htmlFor="manual-price" className="block text-xs font-medium">
                          Preço <span className="text-muted-foreground">(opcional)</span>
                        </label>
                        <input
                          id="manual-price"
                          type="text"
                          value={manualPrice}
                          onChange={(event) => setManualPrice(event.target.value)}
                          placeholder="Ex.: R$ 249,90"
                          autoComplete="off"
                          className="h-9 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="manual-url" className="block text-xs font-medium">
                        URL do link
                      </label>
                      <input
                        id="manual-url"
                        type="url"
                        value={manualUrl}
                        onChange={(event) => setManualUrl(event.target.value)}
                        placeholder="https://…"
                        autoComplete="off"
                        className="h-9 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                      />
                    </div>
                    {state.errors?.manualOfferUrl ? (
                      <p className="text-sm text-destructive">{state.errors.manualOfferUrl[0]}</p>
                    ) : null}
                    {state.errors?.manualOfferName ? (
                      <p className="text-sm text-destructive">{state.errors.manualOfferName[0]}</p>
                    ) : null}
                  </div>
                )}

                {state.errors?.url ? (
                  <p className="text-sm text-destructive">{state.errors.url[0]}</p>
                ) : null}
                {state.errors?.offerUrl ? (
                  <p className="text-sm text-destructive">{state.errors.offerUrl[0]}</p>
                ) : null}
                <FormMessage message={state.message} />

                <Button type="submit" disabled={isPending} className="w-full">
                  {isPending ? 'Salvando…' : 'Salvar na biblioteca'}
                </Button>
              </form>
            </div>
          ) : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
