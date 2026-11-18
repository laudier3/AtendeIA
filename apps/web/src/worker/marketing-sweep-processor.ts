// ─── Processador do sweep do Marketing Autônomo (job recorrente) ───

import { runMarketingSweep } from '@/lib/marketing/marketing-sweep';

export function createMarketingSweepProcessor(): () => Promise<{ enqueued: number }> {
  return async () => {
    return runMarketingSweep();
  };
}
