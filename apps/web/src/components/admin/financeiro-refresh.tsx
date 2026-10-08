'use client';

import { useRouter } from 'next/navigation';

import { cn } from '@smartatende/ui';

/**
 * "Atualizar dados" da seção Financeiro: a página é sem cache
 * (force-dynamic), então o router.refresh() reconsulta a Stripe no
 * servidor e re-renderiza tudo — nenhuma credencial no client.
 */
export function FinanceiroRefreshButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => router.refresh()}
      className={cn(
        'rounded-lg border border-border px-3 py-1.5 text-xs font-medium outline-none transition-colors',
        'hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50',
      )}
    >
      Atualizar dados
    </button>
  );
}
