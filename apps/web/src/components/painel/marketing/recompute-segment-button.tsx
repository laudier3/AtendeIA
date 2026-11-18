'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';
import { RefreshCcw } from 'lucide-react';

import { recomputeSegmentAction, type MarketingFormState } from '@/app/actions/marketing';
import { FormMessage } from '@/components/auth/fields';

/** Recalcula o tamanho do segmento com dados reais (nunca snapshot velho). */
export function RecomputeSegmentButton({ segmentId }: { segmentId: string }) {
  const router = useRouter();
  const [state, action, isPending] = useActionState<MarketingFormState, FormData>(
    recomputeSegmentAction,
    {},
  );

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="segmentId" value={segmentId} />
      <Button type="submit" variant="ghost" size="sm" disabled={isPending}>
        <RefreshCcw data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Recalculando…' : 'Recalcular'}
      </Button>
      <FormMessage message={state.message} ok={state.ok} />
    </form>
  );
}
