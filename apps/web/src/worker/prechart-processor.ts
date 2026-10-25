// Processador da fila `precharts` (out/2026): cria o pré-prontuário do
// agendamento confirmado com retry/backoff gerenciados pela fila. Falha
// de NEGÓCIO (agendamento pendente/cancelado/manual) não é erro de
// infraestrutura — devolve skipped sem retry; falha de banco/rede estoura
// e o BullMQ retenta até notificar (o handler de `failed` do worker cria
// a notificação PRECHART_ERROR no sino do painel).

import { prisma } from '@smartatende/database';
import type { Job } from 'bullmq';

import { createPreChartForAppointment } from '../lib/agenda/prechart-core';

export type PreChartJobData = { tenantId: string; appointmentId: string };

export function createPreChartProcessor() {
  return async (job: Job<PreChartJobData>) => {
    const { tenantId, appointmentId } = job.data;
    const result = await createPreChartForAppointment(tenantId, appointmentId);
    if (!result.ok) return { skipped: result.error };
    return { preChartId: result.preChartId, created: result.created };
  };
}

/** Notificação de falha permanente (chamada pelo handler `failed` do
 * worker na ÚLTIMA tentativa). Deduplicada por agendamento. */
export async function notifyPreChartFailure(job: Job<PreChartJobData>): Promise<void> {
  const { tenantId, appointmentId } = job.data;
  const existing = await prisma.notification.findFirst({
    where: { tenantId, appointmentId, kind: 'PRECHART_ERROR' },
    select: { id: true },
  });
  if (existing) return;
  try {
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
  } catch (error) {
    console.warn('[prechart-worker] falha ao notificar erro do pré-prontuário:', error);
  }
}
