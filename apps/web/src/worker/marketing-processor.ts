// ─── Processador da fila `marketing` (planejador diário por tenant) ─

import { runTenantPlanner } from '@/lib/marketing/marketing-sweep';

export function createMarketingProcessor(): (job: {
  data: { tenantId: string; date: string };
}) => Promise<{ planned: boolean; campaignCount: number }> {
  return async (job) => {
    return runTenantPlanner(job.data.tenantId);
  };
}
