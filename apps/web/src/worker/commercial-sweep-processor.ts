// ─── Processador do sweep comercial (job recorrente) ───────────────
// Roda a varredura completa (respostas de follow-up, expiração, propostas
// e enfileiramento de qualificação). Nunca lança — o próximo tick cobre.

import { runCommercialSweep } from '@/lib/commercial/sweep';

export function createCommercialSweepProcessor(): () => Promise<unknown> {
  return async () => {
    const result = await runCommercialSweep();
    return {
      replies: result.replies,
      expiredDrafts: result.expiredDrafts,
      reenqueuedFollowUps: result.reenqueuedFollowUps,
      proposals: result.proposals,
      qualifyJobs: result.qualifyJobs,
    };
  };
}
