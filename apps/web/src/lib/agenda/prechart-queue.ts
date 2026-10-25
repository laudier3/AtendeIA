// ─── Fila BullMQ de pré-prontuários ────────────────────────────────
// jobId = appointmentId: re-enfileirar o mesmo agendamento nunca duplica
// a criação (e o núcleo é idempotente por chave natural de qualquer
// forma). attempts 5 + backoff exponencial 5s; removeOnComplete/Fail
// limitam o crescimento do Redis. Worker-safe: sem server-only/next/*
// (importado pelo bundle do worker e pelo scheduling-core).

import { getEnv, QUEUES } from '@smartatende/config';
import { Queue } from 'bullmq';
import { prisma } from '@smartatende/database';

import { createPreChartForAppointment } from '@/lib/agenda/prechart-core';
import { createRedisConnection } from '@/lib/redis';

export interface PreChartJobData {
  tenantId: string;
  appointmentId: string;
}

// Mesmo teto das demais filas: com o Redis fora, o add não trava para
// sempre (maxRetriesPerRequest: null).
const ENQUEUE_TIMEOUT_MS = 1500;

let preChartQueue: Queue<PreChartJobData> | null = null;

function getPreChartQueue(): Queue<PreChartJobData> {
  preChartQueue ??= new Queue<PreChartJobData>(QUEUES.precharts, {
    connection: createRedisConnection(getEnv().REDIS_URL),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 2000,
    },
  });
  return preChartQueue;
}

/** Enfileira a criação (idempotente) e devolve false quando o Redis não
 * responde a tempo. */
export async function enqueuePreChartCreation(job: PreChartJobData): Promise<boolean> {
  try {
    const queue = getPreChartQueue();
    await Promise.race([
      queue.add('create-prechart', job, { jobId: job.appointmentId }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('tempo limite ao enfileirar')), ENQUEUE_TIMEOUT_MS),
      ),
    ]);
    return true;
  } catch (error) {
    console.warn('[prechart] fila indisponível:', (error as Error).message);
    return false;
  }
}

/** Notificação de falha permanente no pré-prontuário (sino do painel) —
 * deduplicada por agendamento: falha repetida não repete o sino. */
async function notifyPreChartError(tenantId: string, appointmentId: string): Promise<void> {
  const existing = await prisma.notification.findFirst({
    where: { tenantId, appointmentId, kind: 'PRECHART_ERROR' },
    select: { id: true },
  });
  if (existing) return;
  await prisma.notification.create({
    data: {
      tenantId,
      appointmentId,
      kind: 'PRECHART_ERROR',
      title: 'Pré-prontuário não gerado',
      body: 'O pré-prontuário de um agendamento feito pela IA não pôde ser criado automaticamente. Abra a agenda para revisar.',
      link: '/painel/agenda/agendamentos',
    },
  });
}

/**
 * Garantia de criação do pré-prontuário após confirmação REAL do
 * agendamento (chamada pelo scheduling-core): tenta síncrono (caso comum
 * — o indicador do painel já nasce correto); falha → fila com retry; fila
 * fora do ar → notificação imediata de erro. Erros de negócio (pendente/
 * cancelado/manual) não notificam nem enfileiram — o hook simplesmente
 * não era o caso.
 */
export async function ensurePreChartForConfirmedAppointment(
  tenantId: string,
  appointmentId: string,
): Promise<void> {
  try {
    const result = await createPreChartForAppointment(tenantId, appointmentId);
    if (result.ok || result.error === 'agendamento pendente de confirmação') return;
    if (result.error === 'agendamento cancelado') return;
    if (result.error === 'agendamento manual não gera pré-prontuário') return;
    // Erro inesperado de negócio: a fila revalida e decide.
    const queued = await enqueuePreChartCreation({ tenantId, appointmentId });
    if (!queued) await notifyPreChartError(tenantId, appointmentId);
  } catch (error) {
    console.warn('[prechart] falha ao criar pré-prontuário síncrono:', error);
    const queued = await enqueuePreChartCreation({ tenantId, appointmentId });
    if (!queued) await notifyPreChartError(tenantId, appointmentId);
  }
}
