// ─── Processador da fila `whatsapp-campaign-sweep` ────────────────
// Job recorrente (60s) que re-enfileira campanhas SCHEDULED vencidas
// sem job — rede de segurança do agendamento. NUNCA lança: um tick
// falho é logado e o próximo tick cobre (a varredura é idempotente).
// Worker-safe: sem server-only/next/* (importado pelo bundle esbuild).

import type { Job } from 'bullmq';

import { sweepDueCampaigns } from '@/lib/whatsapp/campaign-sweep-core';

export function createCampaignSweepProcessor() {
  return async function processSweepJob(_job: Job): Promise<{ enqueued: number }> {
    return { enqueued: await sweepDueCampaigns() };
  };
}
