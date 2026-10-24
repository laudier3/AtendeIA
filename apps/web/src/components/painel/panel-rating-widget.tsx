'use client';

import { useActionState, useState } from 'react';
import { Loader2, Star } from 'lucide-react';

import { Button, cn } from '@smartatende/ui';
import { recordPanelRatingAction, type PanelRatingState } from '@/app/actions/evaluations';
import { Banner } from '@/components/auth/fields';

/**
 * Estrelas de avaliação NA CONVERSA do painel (spec de evolução §4):
 * aparece quando a conversa tem um convite AI_SERVICE de canal PANEL
 * (criado ao "Encerrar conversa"). A nota escolhida + comentário opcional
 * vão para a action, que valida o convite contra o tenant da sessão e
 * grava com dedupe — reenvio com evalAllowEdit apenas ATUALIZA a nota.
 */
export function PanelRatingWidget({ inviteId }: { inviteId: string }) {
  const [rating, setRating] = useState(0);
  const [state, action, isPending] = useActionState<PanelRatingState, FormData>(
    recordPanelRatingAction,
    {},
  );

  return (
    <section
      aria-label="Avaliação do atendimento"
      className="rounded-2xl border border-primary/25 bg-primary/8 p-4"
    >
      <p className="text-sm font-semibold text-foreground">
        Como você avalia o atendimento desta conversa?
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        A nota fica registrada para a empresa (1 = péssimo, 5 = excelente).
      </p>

      <form action={action} className="mt-3 space-y-3">
        <input type="hidden" name="inviteId" value={inviteId} />
        <fieldset>
          <legend className="sr-only">Nota de 1 a 5</legend>
          <div className="flex items-center gap-1">
            {[1, 2, 3, 4, 5].map((value) => (
              <label key={value} className="relative cursor-pointer">
                <input
                  type="radio"
                  name="rating"
                  value={value}
                  required
                  checked={rating === value}
                  onChange={() => setRating(value)}
                  className="peer sr-only"
                />
                <Star
                  aria-hidden="true"
                  className={cn(
                    'size-7 transition-colors',
                    rating >= value
                      ? 'fill-amber-400 text-amber-400'
                      : 'text-border peer-hover:text-amber-300',
                  )}
                />
                <span className="sr-only">{value} estrela(s)</span>
              </label>
            ))}
          </div>
        </fieldset>

        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Comentário (opcional)
          <textarea
            name="comment"
            rows={2}
            maxLength={1000}
            placeholder="Conte como foi o atendimento…"
            className="h-auto w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30"
          />
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={isPending || rating === 0}>
            {isPending ? (
              <>
                <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                Enviando…
              </>
            ) : (
              'Enviar avaliação'
            )}
          </Button>
          {state.message ? (
            <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
          ) : null}
        </div>
      </form>
    </section>
  );
}
