'use client';

import { useState } from 'react';
import { Button } from '@smartatende/ui';
import { Check, Copy } from 'lucide-react';

/**
 * Copiar para a área de transferência com feedback "Copiado!" — usado no
 * card da conexão WhatsApp (URL do webhook + token de verificação, que a
 * Meta exige colar na configuração manual).
 */
export function CopyButton({ value, label = 'Copiar' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // Clipboard bloqueado (permissão/contexto não seguro): sem ação.
        }
      }}
    >
      {copied ? (
        <>
          <Check data-icon="inline-start" className="size-3" aria-hidden="true" />
          Copiado!
        </>
      ) : (
        <>
          <Copy data-icon="inline-start" className="size-3" aria-hidden="true" />
          {label}
        </>
      )}
    </Button>
  );
}
