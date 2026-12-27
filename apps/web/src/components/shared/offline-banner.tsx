'use client';

import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

/**
 * Aviso de conexão: mostra uma faixa fixa quando o dispositivo fica sem
 * internet e avisa que as ações dependem de conexão. Offline honesto:
 * nada de prometer sincronização que não existe — o que já estava na tela
 * continua visível e as ações voltam a funcionar quando a rede voltar.
 */
export function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    // Checagem inicial em microtask (fora do corpo síncrono do efeito).
    const initial = window.setTimeout(update, 0);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-0 top-0 z-[70] flex items-center justify-center gap-2 bg-amber-500 px-4 py-2 text-center text-xs font-medium text-amber-950"
    >
      <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
      Você está sem internet — as ações ficam disponíveis quando a conexão voltar.
    </div>
  );
}
