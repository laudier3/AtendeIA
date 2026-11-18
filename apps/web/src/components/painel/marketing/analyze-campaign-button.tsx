'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';
import { Sparkles } from 'lucide-react';

import { analyzeCampaignAction, type MarketingFormState } from '@/app/actions/marketing';
import { FormMessage } from '@/components/auth/fields';

/** Recomendações da IA sobre os resultados reais da campanha. */
export function AnalyzeCampaignButton({ campaignId }: { campaignId: string }) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<MarketingFormState, FormData>(
    analyzeCampaignAction,
    {},
  );

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="campaignId" value={campaignId} />
      <Button type="submit" variant="outline" size="sm" disabled={isPending}>
        <Sparkles data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Analisando…' : 'Recomendações da IA'}
      </Button>
      <FormMessage message={state.message} ok={state.ok} />
      {state.recommendations && state.recommendations.length > 0 ? (
        <div className="rounded-xl border border-border/60 bg-card/60 p-3 text-left">
          <p className="text-xs font-semibold">Recomendações</p>
          <ul className="mt-1 list-inside list-disc space-y-1 text-xs text-muted-foreground">
            {state.recommendations.map((recommendation) => (
              <li key={recommendation}>{recommendation}</li>
            ))}
          </ul>
          {state.nextSteps && state.nextSteps.length > 0 ? (
            <>
              <p className="mt-2 text-xs font-semibold">Próximos passos</p>
              <ul className="mt-1 list-inside list-disc space-y-1 text-xs text-muted-foreground">
                {state.nextSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
