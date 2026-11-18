// ─── Processador da fila `follow-ups` (envio real de acompanhamento) ──
// Um job por follow-up (jobId = id — dedupe). Gates de negócio voltam a
// APPROVED aguardando (WAITING); erro de infra relança (5 tentativas) e
// na última o follow-up vira FAILED FALHA_INTERNA.

import { failFollowUpExhausted, processFollowUp } from '@/lib/commercial/follow-up-send';

export function createFollowUpProcessor(): (job: {
  data: { followUpId: string };
}) => Promise<unknown> {
  return async (job) => {
    const result = await processFollowUp(job.data.followUpId);
    if (result.status === 'SENT') {
      return { sent: true, followUpId: job.data.followUpId };
    }
    return { skipped: true, reason: result.reason ?? result.status };
  };
}

/** Tentativas esgotadas (handler `failed` do worker): FAILED honesto. */
export async function failFollowUpJob(followUpId: string): Promise<void> {
  await failFollowUpExhausted(followUpId);
}
