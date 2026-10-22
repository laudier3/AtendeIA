// ─── Sweep de campanhas agendadas (Fase 9) ────────────────────────
// Rede de segurança do agendamento: a cada 60s, campanhas WHATSAPP
// SCHEDULED vencidas sem job na fila são enfileiradas (jobId = id da
// campanha → dedupe absorve o delayed job ainda vivo). Cobre Redis
// flush, worker fora na hora H e agendamentos longos demais para o
// delay do BullMQ. Worker-safe (sem server-only/next/*).

import { prisma } from '@smartatende/database';

import { enqueueCampaignNow, removeStaleCampaignJob } from '@/lib/whatsapp/campaign-queue';

/** Máximo por varredura — o resto fica para o próximo tick (60s). */
const SWEEP_BATCH = 100;

/** Enfileira as vencidas; devolve quantas entraram na fila. */
export async function sweepDueCampaigns(now = new Date()): Promise<number> {
  const due = await prisma.campaign.findMany({
    where: {
      channel: 'WHATSAPP',
      status: 'SCHEDULED',
      scheduledAt: { lte: now },
    },
    orderBy: { scheduledAt: 'asc' },
    select: { id: true },
    take: SWEEP_BATCH,
  });

  let enqueued = 0;
  for (const campaign of due) {
    // Job CONCLUÍDO/FALHO com o mesmo jobId engole o add (dedupe do
    // BullMQ devolve o job antigo sem criar outro) — a campanha ficaria
    // SCHEDULED para sempre. Remove o obsoleto antes de re-enfileirar.
    await removeStaleCampaignJob(campaign.id);
    if (await enqueueCampaignNow(campaign.id)) enqueued++;
  }
  return enqueued;
}
