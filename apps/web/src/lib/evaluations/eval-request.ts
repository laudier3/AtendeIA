// ─── Solicitação de avaliação (ponto de entrada dos eventos) ───────
// BOOKING/SERVICE → convite + fila (o worker pergunta, respeitando a
// janela de 24h da Meta). AI_SERVICE → só o convite: quem pergunta é o
// fluxo da conversa (reply-core envia logo depois da resposta da IA), o
// que garante a pergunta SEMPRE após um turno real do atendimento.
// Desativado nas configurações ou sem referência válida → nada acontece.

import { prisma } from '@smartatende/database';

import { createEvaluationInvite, type EvaluationInviteInput } from '@/lib/evaluations/eval-core';
import { enqueueEvaluationSend } from '@/lib/evaluations/eval-queue';

export async function requestEvaluation(
  input: EvaluationInviteInput,
): Promise<'created' | 'exists' | 'disabled'> {
  const invite = await createEvaluationInvite(input);
  if (!invite) return 'disabled';
  if (!invite.created) return 'exists';
  if (input.type !== 'AI_SERVICE') {
    // Melhor esforço: sem fila o convite fica PENDING e o próximo inbound
    // do cliente dispara a pergunta (reply-core).
    await enqueueEvaluationSend({ inviteId: invite.inviteId });
  }
  return 'created';
}

/**
 * Convite BOOKING criado APENAS quando o agendamento está CONFIRMADO de
 * fato — (a) nascido CONFIRMADO no book_appointment, ou (b) transição
 * PENDING→CONFIRMED no painel (a empresa confirmou). Agendamento PENDENTE
 * nunca gera pergunta de nota; o convite é idempotente pela dedupeKey
 * (appt:<id>:booking) — transições repetidas não duplicam. Melhor
 * esforço: falha aqui nunca afeta o agendamento (o caller embrulha).
 */
export async function requestBookingEvaluationForAppointment(
  tenantId: string,
  appointmentId: string,
): Promise<void> {
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, tenantId, status: 'CONFIRMED' },
    select: {
      id: true,
      conversationId: true,
      contactId: true,
      professionalId: true,
      serviceId: true,
    },
  });
  // Sem conversa vinculada não há canal para a pergunta → nada a fazer.
  if (!appointment?.conversationId) return;
  await requestEvaluation({
    tenantId,
    type: 'BOOKING',
    channel: 'WHATSAPP',
    conversationId: appointment.conversationId,
    appointmentId: appointment.id,
    contactId: appointment.contactId,
    professionalId: appointment.professionalId,
    serviceId: appointment.serviceId,
  });
}
