// ─── Processador da fila `commercial` (qualificação diária por tenant) ─
// Job { tenantId, date } — idempotente por dia (jobId fixo no sweep).
// Regras para todos os contatos elegíveis, IA para os top-N recentes.

import { runTenantQualification } from '@/lib/commercial/sweep';

export function createCommercialProcessor(): (job: {
  data: { tenantId: string; date: string };
}) => Promise<{ rules: number; ai: number }> {
  return async (job) => {
    return runTenantQualification(job.data.tenantId);
  };
}
