'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Dialog } from '@base-ui/react/dialog';
import { cn } from '@smartatende/ui';
import { CheckCircle2, Loader2, MessageSquareHeart, Star, X } from 'lucide-react';

import {
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_CATEGORY_ORDER,
  FEEDBACK_PRIORITY_LABELS,
  FEEDBACK_PRIORITY_ORDER,
} from '@/lib/feedback/labels';

/**
 * Diálogo de envio de feedback do PAINEL (out/2026) — referência NutriGuard
 * adaptada ao smartatende: categoria/título/descrição/prioridade/nota +
 * origem automática (pathname). Abre por evento custom
 * (smartatende:open-feedback — disparado pelo menu do usuário e pelo link
 * do chat de suporte); montado UMA vez no layout do painel.
 * Anti duplo envio: botão desabilitado durante o POST + guard no handler.
 * XSS: React escapa os textos (nunca dangerouslySetInnerHTML); a validação
 * de verdade vive no servidor (zod + sanitização no schema).
 */

export const FEEDBACK_OPEN_EVENT = 'smartatende:open-feedback';

export function dispatchOpenFeedback(): void {
  window.dispatchEvent(new Event(FEEDBACK_OPEN_EVENT));
}

const GENERIC_ERROR = 'Não foi possível enviar o feedback. Tente novamente em instantes.';

export function FeedbackDialog() {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState('SUGGESTION');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('MEDIUM');
  const [satisfaction, setSatisfaction] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    function onOpen() {
      setOpen(true);
    }
    window.addEventListener(FEEDBACK_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(FEEDBACK_OPEN_EVENT, onOpen);
  }, []);

  const canSubmit = title.trim().length >= 5 && description.trim().length >= 10 && !pending;

  /** Reset ao fechar: o próximo envio nasce limpo (sucesso incluso). */
  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setCategory('SUGGESTION');
      setTitle('');
      setDescription('');
      setPriority('MEDIUM');
      setSatisfaction(null);
      setError(null);
      setSent(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || pending) return;
    setPending(true);
    setError(null);

    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          title: title.trim(),
          description: description.trim(),
          priority,
          ...(satisfaction !== null ? { satisfaction } : {}),
          sourcePage: pathname,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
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
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-[70] max-h-[90dvh] w-[min(94vw,30rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-5 shadow-2xl outline-none sm:p-6">
          {sent ? (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <CheckCircle2 className="size-12 text-primary" aria-hidden="true" />
              <div>
                <Dialog.Title className="text-lg font-bold tracking-tight">
                  Feedback enviado!
                </Dialog.Title>
                <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                  Obrigado por contribuir. A equipe da smartatende vai analisar o que você escreveu.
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
                  <MessageSquareHeart className="size-5" />
                </span>
                <Dialog.Close
                  aria-label="Fechar envio de feedback"
                  className="rounded-lg p-1.5 text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <X className="size-4" aria-hidden="true" />
                </Dialog.Close>
              </div>

              <Dialog.Title className="mt-4 text-lg font-bold tracking-tight">
                Enviar feedback
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                Ajude a melhorar o smartatende: sugestões, problemas, reclamações e elogios chegam
                direto para a nossa equipe.
              </Dialog.Description>

              <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
                <div className="space-y-1.5">
                  <label htmlFor="feedback-category" className="block text-sm font-medium">
                    Categoria
                  </label>
                  <select
                    id="feedback-category"
                    value={category}
                    onChange={(event) => setCategory(event.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {FEEDBACK_CATEGORY_ORDER.map((value) => (
                      <option key={value} value={value}>
                        {FEEDBACK_CATEGORY_LABELS[value]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="feedback-title" className="block text-sm font-medium">
                    Título
                  </label>
                  <input
                    id="feedback-title"
                    type="text"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    maxLength={120}
                    placeholder="Resuma sua ideia em uma frase"
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="feedback-description" className="block text-sm font-medium">
                    Descrição
                  </label>
                  <textarea
                    id="feedback-description"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    maxLength={5000}
                    rows={5}
                    placeholder="Conte o que aconteceu, o que você esperava e como isso impacta o seu dia a dia…"
                    className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="feedback-priority" className="block text-sm font-medium">
                      Prioridade
                    </label>
                    <select
                      id="feedback-priority"
                      value={priority}
                      onChange={(event) => setPriority(event.target.value)}
                      className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {FEEDBACK_PRIORITY_ORDER.map((value) => (
                        <option key={value} value={value}>
                          {FEEDBACK_PRIORITY_LABELS[value]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <span id="feedback-satisfaction-label" className="block text-sm font-medium">
                      Como você avalia sua experiência?{' '}
                      <span className="font-normal text-muted-foreground">(opcional)</span>
                    </span>
                    <div
                      role="radiogroup"
                      aria-labelledby="feedback-satisfaction-label"
                      className="flex items-center gap-0.5"
                    >
                      {[1, 2, 3, 4, 5].map((value) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={satisfaction === value}
                          aria-label={`${value} estrela${value === 1 ? '' : 's'}`}
                          onClick={() => setSatisfaction(satisfaction === value ? null : value)}
                          className="rounded p-0.5 outline-none transition-transform hover:scale-110 focus-visible:ring-3 focus-visible:ring-ring/50"
                        >
                          <Star
                            aria-hidden="true"
                            className={cn(
                              'size-6',
                              satisfaction !== null && value <= satisfaction
                                ? 'fill-amber-500 text-amber-500 dark:fill-amber-400 dark:text-amber-400'
                                : 'text-muted-foreground/50',
                            )}
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <p className="text-xs text-muted-foreground">
                  Origem: <span className="font-mono">{pathname}</span> — enviada automaticamente.
                </p>

                {error && (
                  <p
                    role="alert"
                    className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  >
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={!canSubmit}
                  className={cn(
                    'flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary text-sm font-medium text-primary-foreground transition-colors outline-none',
                    'hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
                  )}
                >
                  {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                  {pending ? 'Enviando…' : 'Enviar feedback'}
                </button>
              </form>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
