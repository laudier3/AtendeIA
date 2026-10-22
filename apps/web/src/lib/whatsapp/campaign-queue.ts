// ─── Fila BullMQ de campanhas de WhatsApp (Fase 9) ─────────────────
// jobId = id da campanha: corrida entre delayed job e sweep (ou replay)
// nunca duplica o job. Agendamento = delayed job (o BullMQ promove ao
// vencer); o sweep recorrente re-enfileira SCHEDULED vencidas sem job —
// rede de segurança contra Redis flush/worker fora na hora H. Sem
// server-only/next/*: importado pelo bundle do worker E pelo agendamento
// server-side (padrão de reply-queue.ts).

import { getEnv, QUEUES } from '@smartatende/config';
import { Queue } from 'bullmq';
import { createRedisConnection } from '@/lib/redis';

export interface WhatsAppCampaignJobData {
  campaignId: string;
}

// BullMQ 5.81: `blockingConnection: false` não cobre Queue.add — com o
// Redis fora, o add esperaria para sempre (maxRetriesPerRequest: null).
const ENQUEUE_TIMEOUT_MS = 1500;

/**
 * Teto de delay do BullMQ (2^31-1 ms ≈ 24,8 dias). Acima disso NÃO há
 * delayed job — ele dispararia CEDO e a campanha sairia antes da hora.
 * O sweep recorrente (60s) enfileira quando vencer.
 */
const MAX_BULLMQ_DELAY_MS = 2_147_000_000;

let campaignQueue: Queue<WhatsAppCampaignJobData> | null = null;

function getCampaignQueue(): Queue<WhatsAppCampaignJobData> {
  campaignQueue ??= new Queue<WhatsAppCampaignJobData>(QUEUES.whatsappCampaigns, {
    connection: createRedisConnection(getEnv().REDIS_URL),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 2000,
    },
  });
  return campaignQueue;
}

async function addCampaignJob(campaignId: string, delayMs: number): Promise<boolean> {
  try {
    const queue = getCampaignQueue();
    await Promise.race([
      queue.add(
        'send-whatsapp-campaign',
        { campaignId },
        {
          jobId: campaignId,
          ...(delayMs > 0 ? { delay: delayMs } : {}),
        },
      ),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('tempo limite ao enfileirar')), ENQUEUE_TIMEOUT_MS),
      ),
    ]);
    return true;
  } catch (error) {
    console.warn('[whatsapp] fila de campanhas indisponível:', (error as Error).message);
    return false;
  }
}

/**
 * Agenda o job para a data da campanha. Devolve false quando o Redis não
 * responde a tempo — o caller avisa, mas o sweep cobre. Agendamentos a
 * mais de ~24 dias ficam SEM job deliberadamente (ver MAX_BULLMQ_DELAY_MS).
 */
export async function scheduleCampaignJob(campaignId: string, scheduledAt: Date): Promise<boolean> {
  const delay = scheduledAt.getTime() - Date.now();
  if (delay > MAX_BULLMQ_DELAY_MS) return true;
  return addCampaignJob(campaignId, Math.max(0, delay));
}

/** Enfileira para JÁ (sweep): jobId dedupe absorve corrida com o delayed. */
export function enqueueCampaignNow(campaignId: string): Promise<boolean> {
  return addCampaignJob(campaignId, 0);
}

/** Remove o job pendente (cancelamento) — best-effort, nunca lança. */
export async function removeCampaignJob(campaignId: string): Promise<void> {
  try {
    await getCampaignQueue().remove(campaignId);
  } catch (error) {
    console.warn('[whatsapp] falha ao remover job de campanha:', (error as Error).message);
  }
}

/**
 * Remove o job da campanha SE ele estiver CONCLUÍDO/FALHO — o dedupe do
 * BullMQ por jobId devolveria o job antigo num `add` (nunca cria outro)
 * e a campanha ficaria presa para sempre (incidente real: retry e sweep
 * de 22/out/2026 "enfileiravam" a cada 60s sem nunca processar).
 * Job waiting/active/delayed é o job vivo do agendamento e fica intacto
 * (remover um ATIVO derrubaria o envio em andamento).
 */
export async function removeStaleCampaignJob(campaignId: string): Promise<void> {
  try {
    const state = await getCampaignQueue().getJobState(campaignId);
    if (state === 'completed' || state === 'failed') {
      await removeCampaignJob(campaignId);
    }
  } catch (error) {
    console.warn(
      '[whatsapp] verificação do estado do job de campanha indisponível:',
      (error as Error).message,
    );
  }
}
