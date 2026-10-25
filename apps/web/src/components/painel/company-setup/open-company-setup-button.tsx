'use client';

import { Settings2 } from 'lucide-react';

import { useCompanySetup } from './company-setup-provider';

/**
 * Abre o modal de configuração da empresa (o MESMO único modal do
 * layout — provider compartilhado; nunca uma segunda instância).
 */
export function OpenCompanySetupButton({ label = 'Reabrir configuração' }: { label?: string }) {
  const { openSetup } = useCompanySetup();
  return (
    <button
      type="button"
      onClick={openSetup}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <Settings2 className="size-4" aria-hidden="true" />
      {label}
    </button>
  );
}
