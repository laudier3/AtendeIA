'use client';

// ─── Detector de prévia de links — Feature 3 ───────────────────────
// Observa o texto do campo (mensagem/conteúdo/assunto): quando uma URL
// http(s) aparece, pede a prévia ao servidor (rota /api/painel/links/
// preview — guard SSRF + rate limit + cache; o navegador NUNCA busca o
// site externo). Estados: carregando → card (ou degrada sem imagem) →
// erro com tentar de novo / dispensar. A prévia é informativa e
// NÃO bloqueia: o dono edita o texto do campo livremente e o card
// acompanha (some quando a URL sai do texto).

import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, ImageOff, X } from 'lucide-react';

import { extractFirstUrl } from '@/lib/extract-url';
import type { LinkPreviewMeta } from '@/lib/link-preview';

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading'; url: string }
  | { status: 'success'; url: string; meta: LinkPreviewMeta }
  | { status: 'error'; url: string; message: string };

const DEBOUNCE_MS = 800;

/**
 * Card de prévia acoplado a um campo de texto. `value` é o texto ATUAL
 * do campo; o componente detecta a URL, busca a prévia (com debounce +
 * corrida protegida) e renderiza carregando/resultado/erro. `label`
 * nomeia o contexto para mensagens acessíveis.
 *
 * O estado de exibição é DERIVADO no render (estado do fetch + URL
 * detectada): nenhuma transição síncrona dentro do effect — a troca de
 * URL já vira "carregando" na renderização seguinte.
 */
export function LinkPreviewDetector({ value, label }: { value: string; label: string }) {
  const url = extractFirstUrl(value);
  const [state, setState] = useState<PreviewState>({ status: 'idle' });
  // Tentar de novo: incrementa o token → o effect re-dispara o fetch.
  const [retryToken, setRetryToken] = useState(0);
  const requestRef = useRef(0);
  // URL dispensada pelo dono (ref: não precisa re-renderizar por si só —
  // o setState idle do dismiss já re-renderiza).
  const dismissedUrlRef = useRef<string | null>(null);

  const dismiss = useCallback(() => {
    dismissedUrlRef.current = url;
    setState({ status: 'idle' });
  }, [url]);

  useEffect(() => {
    if (!url) {
      // URL saiu do texto: um próximo colar pode mostrar prévia de novo.
      dismissedUrlRef.current = null;
      return;
    }
    const requestId = ++requestRef.current;
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/painel/links/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
          signal: controller.signal,
        });
        if (cancelled || requestRef.current !== requestId) return;
        const body = (await response.json()) as LinkPreviewMeta | { error?: string };
        if (!response.ok) {
          const message =
            'error' in body && body.error
              ? body.error
              : 'Não foi possível gerar a prévia deste link.';
          setState({ status: 'error', url, message });
          return;
        }
        setState({ status: 'success', url, meta: body as LinkPreviewMeta });
      } catch {
        if (cancelled || requestRef.current !== requestId) return;
        setState({
          status: 'error',
          url,
          message: 'Não foi possível gerar a prévia deste link.',
        });
      }
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [url, retryToken]);

  if (!url || dismissedUrlRef.current === url) return null;

  // Derivação no render: resultado de OUTRA URL (ou nada ainda) = loading.
  const display: PreviewState =
    state.status !== 'idle' && state.url === url ? state : { status: 'loading', url };

  return (
    <div
      role="status"
      aria-label={`Prévia automática do link — ${label}`}
      className="rounded-xl border border-border bg-card/60 p-3"
    >
      {display.status === 'loading' ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <span
            aria-hidden="true"
            className="size-3.5 animate-spin rounded-full border-2 border-border border-t-primary"
          />
          Buscando prévia do link…
        </p>
      ) : null}

      {display.status === 'success' ? (
        <div className="flex items-start gap-3">
          {display.meta.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- imagem OG de host externo arbitrário (sem remotePatterns)
            <img
              src={display.meta.imageUrl}
              alt=""
              aria-hidden="true"
              onError={(event) => {
                // Fallback sem imagem: card continua só com texto.
                event.currentTarget.style.display = 'none';
              }}
              className="size-16 shrink-0 rounded-lg border border-border object-cover"
            />
          ) : null}
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-start justify-between gap-2">
              <p className="truncate text-sm font-semibold">
                {display.meta.title ?? display.meta.siteName ?? 'Link'}
              </p>
              <button
                type="button"
                aria-label="Dispensar prévia"
                title="Dispensar prévia"
                onClick={dismiss}
                className="rounded-md p-1 text-muted-foreground outline-none transition-colors hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            {display.meta.description ? (
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {display.meta.description}
              </p>
            ) : null}
            <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
              {display.meta.siteName ? (
                <span className="shrink-0 font-medium">{display.meta.siteName}</span>
              ) : null}
              <a
                href={display.meta.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-w-0 items-center gap-1 text-primary hover:underline"
              >
                <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{display.meta.url}</span>
              </a>
            </p>
          </div>
        </div>
      ) : null}

      {display.status === 'error' ? (
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <ImageOff className="size-3.5 shrink-0" aria-hidden="true" />
            {display.message}
          </p>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setState({ status: 'loading', url: display.url });
                setRetryToken((current) => current + 1);
              }}
              className="rounded-md px-2 py-1 text-xs font-medium text-primary outline-none transition-colors hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Tentar de novo
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Dispensar
            </button>
          </div>
        </div>
      ) : null}

      <p className="mt-1.5 text-[11px] text-muted-foreground/70">
        Prévia automática — você pode editar o texto do campo livremente.
      </p>
    </div>
  );
}
