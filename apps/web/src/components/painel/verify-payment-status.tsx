'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';

const POLL_INTERVAL_MS = 3000;
const MAX_POLLS = 10;

/**
 * Botão "Verificar novamente" da tela de confirmação de pagamento. O
 * webhook da Stripe pode levar alguns segundos para virar o status da
 * assinatura no banco — o `router.refresh()` re-executa a página no
 * servidor, que re-verifica e troca do estado de falha para o de sucesso
 * (com o redirect automático) quando a confirmação chegar. O polling
 * para sozinho: máximo de 10 tentativas (~30s) ou desmontagem do
 * componente (a página re-renderiza e a árvore muda).
 */
export function VerifyPaymentStatus({ label = 'Verificar novamente' }: { label?: string }) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!checking) return;
    let polls = 0;
    const interval = setInterval(() => {
      polls += 1;
      if (polls > MAX_POLLS) {
        setChecking(false);
        clearInterval(interval);
        return;
      }
      router.refresh();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [checking, router]);

  return (
    <Button
      variant="outline"
      disabled={checking}
      onClick={() => {
        setChecking(true);
        router.refresh();
      }}
    >
      {checking ? 'Verificando…' : label}
    </Button>
  );
}
