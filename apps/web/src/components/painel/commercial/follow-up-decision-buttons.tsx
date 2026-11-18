'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';
import { Check, RotateCcw, X } from 'lucide-react';

import {
  approveFollowUpAction,
  cancelFollowUpAction,
  rejectFollowUpAction,
  retryFollowUpAction,
  type CommercialFormState,
} from '@/app/actions/commercial';
import { FormMessage } from '@/components/auth/fields';

type FollowUpStatusKey =
  'DRAFT' | 'APPROVED' | 'SENDING' | 'SENT' | 'REPLIED' | 'CLOSED' | 'CANCELLED' | 'FAILED';

/**
 * Decisões do dono sobre um acompanhamento: DRAFT → aprovar/rejeitar;
 * FAILED ou APPROVED-aguardando → tentar de novo; DRAFT/APPROVED →
 * cancelar. Nenhum botão envia nada sem passar pelos gates reais.
 */
export function FollowUpDecisionButtons({
  followUpId,
  status,
}: {
  followUpId: string;
  status: FollowUpStatusKey;
}) {
  const router = useRouter();

  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === 'DRAFT' ? (
        <>
          <DecisionForm
            followUpId={followUpId}
            action={approveFollowUpAction}
            label="Aprovar e enviar"
            icon={<Check data-icon="inline-start" aria-hidden="true" />}
            variant="default"
            router={router}
          />
          <DecisionForm
            followUpId={followUpId}
            action={rejectFollowUpAction}
            label="Rejeitar"
            icon={<X data-icon="inline-start" aria-hidden="true" />}
            variant="outline"
            router={router}
          />
        </>
      ) : null}
      {(status === 'FAILED' || status === 'APPROVED') && (
        <DecisionForm
          followUpId={followUpId}
          action={retryFollowUpAction}
          label="Tentar novamente"
          icon={<RotateCcw data-icon="inline-start" aria-hidden="true" />}
          variant="outline"
          router={router}
        />
      )}
      {(status === 'DRAFT' || status === 'APPROVED') && (
        <DecisionForm
          followUpId={followUpId}
          action={cancelFollowUpAction}
          label="Cancelar"
          variant="ghost"
          router={router}
        />
      )}
    </div>
  );
}

function DecisionForm({
  followUpId,
  action,
  label,
  icon,
  variant,
  router,
}: {
  followUpId: string;
  action: (prev: CommercialFormState, formData: FormData) => Promise<CommercialFormState>;
  label: string;
  icon?: React.ReactNode;
  variant: 'default' | 'outline' | 'ghost';
  router: ReturnType<typeof useRouter>;
}) {
  const [state, formAction, isPending] = useActionState<CommercialFormState, FormData>(action, {});

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={formAction} className="space-y-1">
      <input type="hidden" name="followUpId" value={followUpId} />
      <Button type="submit" variant={variant} size="sm" disabled={isPending}>
        {icon}
        {isPending ? 'Processando…' : label}
      </Button>
      <FormMessage message={state.message} ok={state.ok} />
    </form>
  );
}
