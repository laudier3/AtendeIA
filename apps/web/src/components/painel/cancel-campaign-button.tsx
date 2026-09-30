'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';

import { cancelCampaignAction } from '@/app/actions/campaigns';

/**
 * Cancelamento de campanha AGENDADA (client — a action é bound). Estado
 * local com isPending próprio; a action já revalida o path no sucesso.
 */
export function CancelCampaignButton({ campaignId }: { campaignId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function handleCancel(): Promise<void> {
    setPending(true);
    setMessage(null);
    try {
      const result = await cancelCampaignAction(campaignId);
      if (!result.ok) {
        setMessage(result.message ?? 'Não foi possível cancelar a campanha.');
        return;
      }
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <span className="flex flex-col items-end gap-1">
      <Button
        type="button"
        variant="outline"
        className="h-8 px-2 text-xs"
        onClick={handleCancel}
        disabled={pending}
      >
        {pending ? 'Cancelando…' : 'Cancelar'}
      </Button>
      {message ? <span className="text-xs text-destructive">{message}</span> : null}
    </span>
  );
}
