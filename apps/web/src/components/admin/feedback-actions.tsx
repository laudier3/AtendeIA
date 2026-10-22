'use client';

import { useActionState } from 'react';

import { cn } from '@smartatende/ui';

import { updateFeedbackTriageAction } from '@/app/actions/feedback';
import {
  FEEDBACK_PRIORITY_LABELS,
  FEEDBACK_PRIORITY_ORDER,
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_STATUS_ORDER,
  type FeedbackPriority,
  type FeedbackStatus,
} from '@/lib/feedback/labels';

/**
 * Formulário de triagem do detalhe do feedback (status + prioridade) —
 * server action com permissão revalidada no servidor; feedback inline
 * (sem sistema de toast no projeto) com banner de sucesso/erro.
 */
export function FeedbackTriageForm({
  feedbackId,
  status,
  priority,
}: {
  feedbackId: string;
  status: FeedbackStatus;
  priority: FeedbackPriority;
}) {
  const [state, formAction, isPending] = useActionState(updateFeedbackTriageAction, {});

  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="id" value={feedbackId} />

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor={`status-${feedbackId}`} className="block text-xs font-medium">
            Status
          </label>
          <select
            id={`status-${feedbackId}`}
            name="status"
            defaultValue={status}
            disabled={isPending}
            className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
          >
            {FEEDBACK_STATUS_ORDER.map((value) => (
              <option key={value} value={value}>
                {FEEDBACK_STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`priority-${feedbackId}`} className="block text-xs font-medium">
            Prioridade
          </label>
          <select
            id={`priority-${feedbackId}`}
            name="priority"
            defaultValue={priority}
            disabled={isPending}
            className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
          >
            {FEEDBACK_PRIORITY_ORDER.map((value) => (
              <option key={value} value={value}>
                {FEEDBACK_PRIORITY_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <span className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={isPending}
          className={cn(
            'h-9 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors outline-none',
            'hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
          )}
        >
          {isPending ? 'Salvando…' : 'Salvar triagem'}
        </button>
        {state.message && (
          <span
            aria-live="polite"
            className={cn('text-xs', state.ok ? 'text-primary' : 'text-destructive')}
          >
            {state.message}
          </span>
        )}
      </span>
    </form>
  );
}
