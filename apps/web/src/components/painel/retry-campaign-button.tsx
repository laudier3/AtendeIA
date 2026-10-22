'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';

import { retryCampaignAction } from '@/app/actions/campaigns';

/**
 * Retomada de campanha de WhatsApp que FALHOU (client — a action é
 * bound). Só quem já foi enviado/opt-out fica intacto; os FAILED voltam à
 * fila e o envio retoma do checkpoint. A action revalida o path.
 */
export function RetryCampaignButton({ campaignId }: { campaignId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function handleRetry(): Promise<void> {
    setPending(true);
    setMessage(null);
    try {
      const result = await retryCampaignAction(campaignId);
      if (!result.ok) {
        setMessage(result.message ?? 'Não foi possível reprocessar a campanha.');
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
        onClick={handleRetry}
        disabled={pending}
      >
        {pending ? 'Reenfileirando…' : 'Tentar novamente'}
      </Button>
      {message ? <span className="text-xs text-destructive">{message}</span> : null}
    </span>
  );
}
