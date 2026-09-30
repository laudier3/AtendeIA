'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Contagem regressiva que redireciona sozinha (tela de agradecimento do
 * checkout → integração do WhatsApp). O usuário pode ignorar a espera
 * clicando no botão da página — o redirect automático é conveniência.
 */
export function SuccessRedirect({ target, seconds }: { target: string; seconds: number }) {
  const router = useRouter();
  const [left, setLeft] = useState(seconds);

  useEffect(() => {
    if (left <= 0) {
      router.replace(target);
      return;
    }
    const timer = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [left, router, target]);

  return (
    <p className="mt-6 text-xs text-muted-foreground" aria-live="polite">
      Redirecionando para a integração do WhatsApp em {left}s…
    </p>
  );
}
