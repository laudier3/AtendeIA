'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Refetch automático da área do profissional: reusa o MESMO stream SSE do
 * painel (canal do tenant da sessão — para o profissional-only, o tenant
 * é o do acesso). Cada evento relevante vira router.refresh() e o
 * servidor re-renderiza a agenda (o servidor continua dono dos dados).
 */
export function ProfessionalRealtimeRefetch() {
  const router = useRouter();

  useEffect(() => {
    const stream = new EventSource('/api/painel/notifications/stream');
    stream.onmessage = () => router.refresh();
    stream.addEventListener('expired', () => stream.close());
    return () => stream.close();
  }, [router]);

  return null;
}
