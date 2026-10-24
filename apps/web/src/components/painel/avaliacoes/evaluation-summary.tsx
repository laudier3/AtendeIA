'use client';

import { useActionState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';

import { Badge, Button } from '@smartatende/ui';
import { summarizeEvaluationsAction, type EvaluationSummaryState } from '@/app/actions/evaluations';

/**
 * Resumo de avaliações por IA (§5): só comentários REAIS entram no prompt
 * e o resultado SEMPRE mostra o tamanho da amostra — abaixo de 5 o
 * disclaimer de limitação aparece ao lado do texto (amostra pequena não
 * sustenta conclusão estatística).
 */
export function EvaluationSummary({ totalEvaluations }: { totalEvaluations: number }) {
  const [state, action, isPending] = useActionState<EvaluationSummaryState, FormData>(
    summarizeEvaluationsAction,
    {},
  );

  return (
    <div className="rounded-2xl border border-border/60 bg-card/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles
            className="size-4 shrink-0 text-fuchsia-600 dark:text-fuchsia-400"
            aria-hidden="true"
          />
          <p className="text-sm font-semibold tracking-tight">Resumo com IA</p>
        </div>
        <form action={action}>
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={isPending || totalEvaluations === 0}
          >
            {isPending ? (
              <>
                <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                Gerando…
              </>
            ) : (
              <>
                <Sparkles className="size-4" data-icon="inline-start" aria-hidden="true" />
                Gerar resumo dos comentários
              </>
            )}
          </Button>
        </form>
      </div>

      {state.message ? (
        <p className="mt-3 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {state.message}
        </p>
      ) : null}

      {state.summary ? (
        <div className="mt-3">
          <p className="whitespace-pre-line text-sm leading-relaxed text-foreground">
            {state.summary}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge className="bg-muted text-muted-foreground">
              Amostra: {state.sampleSize} comentário(s) reais
            </Badge>
            {state.smallSample ? (
              <p className="text-xs text-muted-foreground">
                Amostra pequena: o resumo indica tendências iniciais, não conclusões estatísticas.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
