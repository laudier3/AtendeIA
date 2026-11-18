'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';
import { Check, Sparkles, X } from 'lucide-react';

import {
  approvePlanAction,
  approvePlannedCampaignAction,
  cancelPlannedCampaignAction,
  planNowAction,
  rejectPlanAction,
  type MarketingFormState,
} from '@/app/actions/marketing';
import { FormMessage } from '@/components/auth/fields';

function DecisionForm({
  hiddenName,
  hiddenValue,
  action,
  label,
  icon,
  variant,
  router,
}: {
  hiddenName: string;
  hiddenValue: string;
  action: (prev: MarketingFormState, formData: FormData) => Promise<MarketingFormState>;
  label: string;
  icon?: React.ReactNode;
  variant: 'default' | 'outline' | 'ghost';
  router: ReturnType<typeof useRouter>;
}) {
  const [state, formAction, isPending] = useActionState<MarketingFormState, FormData>(action, {});

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={formAction} className="space-y-1">
      <input type="hidden" name={hiddenName} value={hiddenValue} />
      <Button type="submit" variant={variant} size="sm" disabled={isPending}>
        {icon}
        {isPending ? 'Processando…' : label}
      </Button>
      <FormMessage message={state.message} ok={state.ok} />
    </form>
  );
}

/** Decisões do plano: aprovar (libera as campanhas) ou rejeitar. */
export function PlanDecisionButtons({
  planId,
  status,
}: {
  planId: string;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'ARCHIVED';
}) {
  const router = useRouter();
  if (status !== 'PROPOSED') return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <DecisionForm
        hiddenName="planId"
        hiddenValue={planId}
        action={approvePlanAction}
        label="Aprovar plano"
        icon={<Check data-icon="inline-start" aria-hidden="true" />}
        variant="default"
        router={router}
      />
      <DecisionForm
        hiddenName="planId"
        hiddenValue={planId}
        action={rejectPlanAction}
        label="Rejeitar"
        icon={<X data-icon="inline-start" aria-hidden="true" />}
        variant="outline"
        router={router}
      />
    </div>
  );
}

/** Decisões de uma campanha planejada: aprovar (agenda e envia pelo
 * pipeline real) ou cancelar — nunca envia sem decisão humana. */
export function PlannedCampaignDecisionButtons({
  plannedId,
  status,
}: {
  plannedId: string;
  status: 'DRAFT' | 'SCHEDULED' | 'CANCELLED';
}) {
  const router = useRouter();

  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === 'DRAFT' ? (
        <>
          <DecisionForm
            hiddenName="plannedId"
            hiddenValue={plannedId}
            action={approvePlannedCampaignAction}
            label="Aprovar e agendar"
            icon={<Check data-icon="inline-start" aria-hidden="true" />}
            variant="default"
            router={router}
          />
          <DecisionForm
            hiddenName="plannedId"
            hiddenValue={plannedId}
            action={cancelPlannedCampaignAction}
            label="Cancelar"
            variant="ghost"
            router={router}
          />
        </>
      ) : null}
    </div>
  );
}

/** Botão "Planejar agora" — pede UM plano de campanhas à IA. */
export function PlanNowButton() {
  const router = useRouter();
  const [state, action, isPending] = useActionState<MarketingFormState, FormData>(
    planNowAction,
    {},
  );

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={action} className="space-y-2">
      <Button type="submit" variant="outline" disabled={isPending}>
        <Sparkles data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Planejando…' : 'Planejar com IA'}
      </Button>
      <FormMessage message={state.message} ok={state.ok} />
    </form>
  );
}
