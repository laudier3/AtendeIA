'use client';

import { useEffect, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { cn } from '@smartatende/ui';
import { Loader2, Star, StarHalf, X } from 'lucide-react';

/**
 * Modal de avaliação do painel (out/2026) — aparece no MÁXIMO 1x por dia
 * e para de vez quando o usuário avalia (estado no servidor, em
 * User.preferences — sobrevive a troca de navegador). A decisão "mostrar
 * agora?" é feita no RSC do layout (getRatingPromptStatus); aqui só o
 * portão CLIENTE:
 *  - flag de supressão `smartatende.rating.suppress` (e2e e demos);
 *  - espera o tour do painel terminar (chave `smartatende.tour.done`) para
 *    nunca empilhar dois modais no primeiro acesso;
 *  - atraso de 1,2s para não interromper a aterrissagem no painel.
 * "Agora não" e o X adiam por 24h (POST dismiss); a nota vira um Feedback
 * RATING na triagem do /admin/feedback. XSS: React escapa os textos; a
 * validação real vive no servidor (zod no /api/rating).
 */

const TOUR_DONE_KEY = 'smartatende.tour.done';
const SUPPRESS_KEY = 'smartatende.rating.suppress';
const OPEN_DELAY_MS = 1200;
const TOUR_POLL_INTERVAL_MS = 400;
const TOUR_WAIT_DEADLINE_MS = 90_000;

const GENERIC_ERROR = 'Não foi possível enviar a avaliação. Tente novamente em instantes.';

export function RatingPromptDialog({ shouldShow }: { shouldShow: boolean }) {
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  // Idempotente de propósito: em dev o StrictMode roda mount→cleanup→mount;
  // todos os timers são rastreados e limpos no cleanup — a 2ª rodada
  // reagenda do zero (sem startedRef, que congelaria o "nunca abrir").
  useEffect(() => {
    if (!shouldShow) return;

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let openTimer: ReturnType<typeof setTimeout> | undefined;

    try {
      if (window.localStorage.getItem(SUPPRESS_KEY) === '1') return;
    } catch {
      // Armazenamento indisponível: segue o fluxo normal.
    }

    function openAfterDelay(): void {
      openTimer = setTimeout(() => {
        if (!cancelled) setOpen(true);
      }, OPEN_DELAY_MS);
    }

    /** Não empilhar sobre o tour do painel: só abre quando ele termina. */
    function waitForTour(deadline: number): void {
      if (cancelled) return;
      let done = false;
      try {
        done = window.localStorage.getItem(TOUR_DONE_KEY) === '1';
      } catch {
        // Sem armazenamento: não há como saber do tour — abre assim mesmo.
        done = true;
      }
      if (done) {
        openAfterDelay();
        return;
      }
      if (Date.now() >= deadline) return; // tour não terminou: não abre
      pollTimer = setTimeout(() => waitForTour(deadline), TOUR_POLL_INTERVAL_MS);
    }

    waitForTour(Date.now() + TOUR_WAIT_DEADLINE_MS);
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (openTimer) clearTimeout(openTimer);
    };
  }, [shouldShow]);

  /** Qualquer fechamento adia por 24h ("Agora não", X, backdrop, Esc).
   * Fire-and-forget: fecha mesmo se o POST falhar — o pior caso é o modal
   * reaparecer no próximo carregamento. */
  function handleDismiss(): void {
    setOpen(false);
    if (sent) return; // já avaliado: nada a adiar
    void fetch('/api/rating', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'dismiss' }),
    }).catch(() => undefined);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (rating === null || pending) return;
    setPending(true);
    setError(null);

    try {
      const response = await fetch('/api/rating', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          rating,
          ...(comment.trim().length > 0 ? { comment: comment.trim() } : {}),
        }),
      });
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setError(body?.error ?? GENERIC_ERROR);
        return;
      }
      setSent(true);
    } catch {
      setError(GENERIC_ERROR);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) handleDismiss();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[65] bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-[65] max-h-[90dvh] w-[min(94vw,26rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-5 shadow-2xl outline-none sm:p-6">
          {sent ? (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <span
                aria-hidden="true"
                className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary ring-1 ring-primary/20"
              >
                <StarHalf className="size-6" />
              </span>
              <div>
                <Dialog.Title className="text-lg font-bold tracking-tight">
                  Obrigado pela avaliação!
                </Dialog.Title>
                <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  Sua nota ajuda a smartatende a melhorar cada vez mais.
                </Dialog.Description>
              </div>
              <Dialog.Close
                className={cn(
                  'inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors outline-none',
                  'hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50',
                )}
              >
                Fechar
              </Dialog.Close>
            </div>
          ) : (
            <>
              <div className="flex items-start justify-between gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20"
                >
                  <Star className="size-5" />
                </span>
                <Dialog.Close
                  aria-label="Fechar avaliação"
                  className="rounded-lg p-1.5 text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <X className="size-4" aria-hidden="true" />
                </Dialog.Close>
              </div>

              <Dialog.Title className="mt-4 text-lg font-bold tracking-tight">
                Como está sendo sua experiência?
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                Dê uma nota de 1 a 5 para o painel do smartatende. É rapidinho e nos ajuda a
                melhorar — depois de avaliar, não vamos mais te perguntar.
              </Dialog.Description>

              <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
                <div className="space-y-1.5">
                  <span id="rating-stars-label" className="block text-sm font-medium">
                    Sua nota
                  </span>
                  <div
                    role="radiogroup"
                    aria-labelledby="rating-stars-label"
                    className="flex items-center justify-between rounded-xl border border-border bg-muted/40 px-4 py-3"
                  >
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={rating === value}
                        aria-label={`${value} estrela${value === 1 ? '' : 's'}`}
                        onClick={() => setRating(rating === value ? null : value)}
                        className="rounded p-1 outline-none transition-transform hover:scale-110 focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        <Star
                          aria-hidden="true"
                          className={cn(
                            'size-8',
                            rating !== null && value <= rating
                              ? 'fill-amber-500 text-amber-500 dark:fill-amber-400 dark:text-amber-400'
                              : 'text-muted-foreground/40',
                          )}
                        />
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="rating-comment" className="block text-sm font-medium">
                    Conte mais <span className="font-normal text-muted-foreground">(opcional)</span>
                  </label>
                  <textarea
                    id="rating-comment"
                    value={comment}
                    onChange={(event) => setComment(event.target.value)}
                    maxLength={2000}
                    rows={3}
                    placeholder="O que você mais gostou? O que podemos melhorar?"
                    className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                  />
                </div>

                {error && (
                  <p
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  >
                    {error}
                  </p>
                )}

                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={handleDismiss}
                    disabled={pending}
                    className={cn(
                      'inline-flex h-10 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium transition-colors outline-none',
                      'hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
                    )}
                  >
                    Agora não
                  </button>
                  <button
                    type="submit"
                    disabled={rating === null || pending}
                    className={cn(
                      'inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors outline-none',
                      'hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
                    )}
                  >
                    {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                    {pending ? 'Enviando…' : 'Enviar avaliação'}
                  </button>
                </div>
              </form>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
