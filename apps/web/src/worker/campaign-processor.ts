// ─── Processador da fila `whatsapp-campaigns` ─────────────────────
// Cada job é UMA campanha (jobId = id da campanha). O núcleo vive em
// lib/whatsapp/campaign-core.ts. Retry: erro sistêmico relança para o
// BullMQ re-tentar (attempts 5 + backoff exponencial definidos em
// campaign-queue.ts); o checkpoint de PENDING retoma de onde parou. Na
// ÚLTIMA tentativa, a campanha vira FAILED e os PENDING ganham o código
// do gate (ou FALHA_INTERNA) — o relatório explica o que aconteceu.
// Worker-safe: sem server-only/next/* (importado pelo bundle esbuild).

import type { Job } from 'bullmq';

import {
  CampaignGateError,
  failCampaignExhausted,
  processWhatsAppCampaign,
} from '@/lib/whatsapp/campaign-core';
import type { WhatsAppCampaignJobData } from '@/lib/whatsapp/campaign-queue';

export function createCampaignProcessor() {
  return async function processCampaignJob(
    job: Job<WhatsAppCampaignJobData>,
  ): Promise<{ status: string; sent: number; failed: number }> {
    try {
      return await processWhatsAppCampaign(job.data.campaignId);
    } catch (error) {
      // Mesmo cálculo do whatsapp-processor: attemptsMade vale N-1 durante
      // a execução N — a atual é a última quando attemptsMade + 1 >=
      // attempts. Nas anteriores, relançar para o BullMQ agendar o retry.
      const maxAttempts = job.opts.attempts ?? 1;
      if (job.attemptsMade + 1 < maxAttempts) {
        throw error;
      }

      const gateCode = error instanceof CampaignGateError ? error.code : undefined;
      try {
        await failCampaignExhausted(job.data.campaignId, gateCode);
      } catch (failure) {
        console.error('[campaign-worker] falha ao marcar campanha exaurida:', failure);
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(
        `[campaign-worker] campanha ${job.data.campaignId} esgotou ${maxAttempts} tentativa(s) (${errorMessage})`,
      );
      return { status: 'FAILED', sent: 0, failed: 0 };
    }
  };
}
