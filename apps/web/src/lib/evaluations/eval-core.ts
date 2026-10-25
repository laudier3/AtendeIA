// ─── Núcleo de avaliações de clientes (espec. de evolução, out/2026) ──
// Worker-safe (sem server-only/next/*): importado pelo worker, pelas
// actions do painel e pelo pipeline do WhatsApp (reply-core).
//
// Modelo em 2 etapas:
//   1. CONVITE (EvaluationInvite) — criado no evento configurável (fim de
//      atendimento da IA, agendamento ou conclusão do serviço) com chave
//      de dedupe determinística. `sentAt` marca que a pergunta FOI enviada
//      ao cliente: a captura só aceita resposta de pergunta feita, e um
//      convite nunca perguntado fica PENDING como "sem resposta".
//   2. RESPOSTA (Evaluation) — nota 1–5 (+ comentário opcional) grava a
//      avaliação e marca o convite ANSWERED. Convite sem resposta nunca
//      vira nota inventada; reenvio de nota com evalAllowEdit ATUALIZA a
//      linha existente (nunca duplica).
//
// Idempotência: @@unique([tenantId, dedupeKey]) nas duas tabelas — evento
// repetido (retry do worker, IA insistindo) nunca cria linha duplicada.

import { prisma } from '@smartatende/database';

export type EvaluationTypeKey = 'AI_SERVICE' | 'BOOKING' | 'SERVICE';
export type EvaluationChannelKey = 'WHATSAPP' | 'PANEL';

/** Flag de AgendaSettings que habilita cada tipo de avaliação. */
export const EVAL_TYPE_SETTINGS_FLAG = {
  AI_SERVICE: 'evalAfterAiService',
  BOOKING: 'evalAfterBooking',
  SERVICE: 'evalAfterService',
} as const;

/** Linha mínima de convite usada pelas funções deste módulo (estrutural —
 * qualquer SELECT do Prisma que retorne estes campos serve). */
export type EvaluationInviteRow = {
  id: string;
  tenantId: string;
  dedupeKey: string;
  type: EvaluationTypeKey;
  channel: string;
  conversationId: string | null;
  appointmentId: string | null;
  contactId: string | null;
  professionalId: string | null;
  serviceId: string | null;
  status: string;
  evaluationId: string | null;
  invitedAt: Date;
  respondedAt: Date | null;
  sentAt: Date | null;
};

export type EvaluationInviteInput = {
  tenantId: string;
  type: EvaluationTypeKey;
  channel?: EvaluationChannelKey;
  conversationId?: string | null;
  appointmentId?: string | null;
  contactId?: string | null;
  professionalId?: string | null;
  serviceId?: string | null;
};

/**
 * Chave de dedupe determinística do evento avaliado:
 *   AI_SERVICE → conv:<conversationId>:ai
 *   BOOKING    → appt:<appointmentId>:booking
 *   SERVICE    → appt:<appointmentId>:service
 * Sem a referência exigida pelo tipo, não há evento a avaliar → null.
 */
export function evaluationDedupeKey(input: EvaluationInviteInput): string | null {
  if (input.type === 'BOOKING' || input.type === 'SERVICE') {
    return input.appointmentId
      ? `appt:${input.appointmentId}:${input.type === 'BOOKING' ? 'booking' : 'service'}`
      : null;
  }
  return input.conversationId ? `conv:${input.conversationId}:ai` : null;
}

/**
 * Cria o convite de avaliação do evento (idempotente). Devolve null quando
 * o tipo está DESATIVADO nas configurações (evalAfter*) ou o evento não tem
 * referência válida — o caller não pergunta nada. P2002 (evento repetido)
 * devolve o convite existente em vez de duplicar.
 */
export async function createEvaluationInvite(
  input: EvaluationInviteInput,
): Promise<{ inviteId: string; created: boolean } | null> {
  const dedupeKey = evaluationDedupeKey(input);
  if (!dedupeKey) return null;

  const settings = await prisma.agendaSettings.findUnique({
    where: { tenantId: input.tenantId },
    select: { [EVAL_TYPE_SETTINGS_FLAG[input.type]]: true },
  });
  // Sem linha de settings valem os defaults do schema (todos true).
  const flag = EVAL_TYPE_SETTINGS_FLAG[input.type];
  if (settings && !settings[flag]) return null;

  try {
    const invite = await prisma.evaluationInvite.create({
      data: {
        tenantId: input.tenantId,
        dedupeKey,
        type: input.type,
        channel: input.channel ?? 'WHATSAPP',
        conversationId: input.conversationId ?? null,
        appointmentId: input.appointmentId ?? null,
        contactId: input.contactId ?? null,
        professionalId: input.professionalId ?? null,
        serviceId: input.serviceId ?? null,
      },
    });
    return { inviteId: invite.id, created: true };
  } catch (error) {
    // P2002 = violação de unicidade. Cópia local (este arquivo é worker-safe).
    if ((error as { code?: string }).code !== 'P2002') throw error;
    const existing = await prisma.evaluationInvite.findUnique({
      where: { tenantId_dedupeKey: { tenantId: input.tenantId, dedupeKey } },
      select: { id: true },
    });
    if (existing) return { inviteId: existing.id, created: false };
    throw error;
  }
}

/** Convite PENDING cuja pergunta JÁ foi enviada (captura de nota no chat). */
export async function findPendingRatingInvite(
  tenantId: string,
  conversationId: string,
): Promise<EvaluationInviteRow | null> {
  return prisma.evaluationInvite.findFirst({
    where: {
      tenantId,
      conversationId,
      channel: 'WHATSAPP',
      status: 'PENDING',
      evaluationId: null,
      sentAt: { not: null },
    },
    orderBy: { invitedAt: 'desc' },
  });
}

/** Convites PENDING ainda NÃO perguntados (envio adiado ou recém-criado). */
export async function findUnsentInvites(
  tenantId: string,
  conversationId: string,
): Promise<EvaluationInviteRow[]> {
  return prisma.evaluationInvite.findMany({
    where: {
      tenantId,
      conversationId,
      channel: 'WHATSAPP',
      status: 'PENDING',
      evaluationId: null,
      sentAt: null,
    },
    orderBy: { invitedAt: 'asc' },
  });
}

/** Convite PENDING de canal PAINEL (estrelas na conversa — a pergunta é
 * o próprio widget, então sentAt não é exigido). null = nada a responder. */
export async function findPendingPanelInvite(
  tenantId: string,
  conversationId: string,
): Promise<EvaluationInviteRow | null> {
  return prisma.evaluationInvite.findFirst({
    where: {
      tenantId,
      conversationId,
      channel: 'PANEL',
      status: 'PENDING',
      evaluationId: null,
    },
    orderBy: { invitedAt: 'desc' },
  });
}

/** Estados que comprovam que o agendamento FOI confirmado de verdade
 * (CONFIRMED nasce na reserva; os demais só existem depois dela). */
const CONFIRMED_LIKE_STATUSES = ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] as const;

export type AiServiceEvaluationEligibility =
  | { eligible: true }
  | { eligible: false; reason: 'pending-appointment' | 'canceled-before-confirmation' };

/**
 * Elegibilidade da avaliação de ATENDIMENTO (AI_SERVICE) — o BACKEND é a
 * fonte da verdade, nunca o prompt nem a conversa: a IA pode pedir
 * request_evaluation, mas o estado PERSISTIDO do agendamento decide.
 *
 * Regras (spec de correção, out/2026):
 * - QUALQUER agendamento PENDING vivo na conversa → recusa (aguardando
 *   aprovação/confirmação externa — o atendimento não terminou);
 * - sem agendamento nenhum → permitido (atendimento comum, dúvida
 *   resolvida — o sistema de avaliação existente continua igual);
 * - último agendamento CANCELLED → permitido SÓ quando algum agendamento
 *   da conversa chegou a um estado confirmado (cancelamento DEPOIS de
 *   confirmar = houve experiência real; cancelado ANTES da confirmação
 *   nunca gera pedido);
 * - último agendamento confirmado (ou posterior) → permitido.
 */
export async function getAiServiceEvaluationEligibility(
  tenantId: string,
  conversationId: string,
): Promise<AiServiceEvaluationEligibility> {
  const pending = await prisma.appointment.findFirst({
    where: { tenantId, conversationId, status: 'PENDING' },
    select: { id: true },
  });
  if (pending) return { eligible: false, reason: 'pending-appointment' };

  const latest = await prisma.appointment.findFirst({
    where: { tenantId, conversationId },
    orderBy: { createdAt: 'desc' },
    select: { status: true },
  });
  if (!latest) return { eligible: true };

  if (latest.status === 'CANCELLED') {
    const confirmed = await prisma.appointment.findFirst({
      where: { tenantId, conversationId, status: { in: [...CONFIRMED_LIKE_STATUSES] } },
      select: { id: true },
    });
    if (!confirmed) return { eligible: false, reason: 'canceled-before-confirmation' };
  }
  return { eligible: true };
}

/** Marca a pergunta como enviada (só quando ainda null — corrida segura). */
export async function markInviteSent(inviteId: string): Promise<void> {
  await prisma.evaluationInvite.updateMany({
    where: { id: inviteId, sentAt: null },
    data: { sentAt: new Date() },
  });
}

/**
 * Grava a resposta de nota do convite:
 * - convite PENDING → cria a Evaluation e marca ANSWERED (transação);
 * - convite JÁ respondido → com evalAllowEdit ATUALIZA a nota existente;
 *   sem edição, devolve 'already-answered' (a mensagem segue o fluxo).
 */
export async function recordEvaluationAnswer({
  tenantId,
  invite,
  rating,
}: {
  tenantId: string;
  invite: EvaluationInviteRow;
  rating: number;
}): Promise<'recorded' | 'edited' | 'already-answered'> {
  if (invite.evaluationId) {
    if (!(await evaluationEditAllowed(tenantId))) return 'already-answered';
    await prisma.evaluation.update({
      where: { id: invite.evaluationId },
      data: { rating },
    });
    return 'edited';
  }

  try {
    const evaluation = await prisma.$transaction(async (tx) => {
      const row = await tx.evaluation.create({
        data: {
          tenantId,
          dedupeKey: invite.dedupeKey,
          type: invite.type,
          channel: invite.channel as EvaluationChannelKey,
          rating,
          conversationId: invite.conversationId,
          appointmentId: invite.appointmentId,
          contactId: invite.contactId,
          professionalId: invite.professionalId,
          serviceId: invite.serviceId,
        },
      });
      await tx.evaluationInvite.update({
        where: { id: invite.id },
        data: { status: 'ANSWERED', evaluationId: row.id, respondedAt: new Date() },
      });
      return row;
    });
    return 'recorded';
  } catch (error) {
    // Corrida rara (2 jobs no mesmo convite): a dedupeKey única na
    // Evaluation segura — a segunda gravação não existe, resposta já vale.
    if ((error as { code?: string }).code !== 'P2002') throw error;
    return 'already-answered';
  }
}

/** evalAllowEdit do tenant (default true quando não há settings). */
export async function evaluationEditAllowed(tenantId: string): Promise<boolean> {
  const settings = await prisma.agendaSettings.findUnique({
    where: { tenantId },
    select: { evalAllowEdit: true },
  });
  return settings?.evalAllowEdit ?? true;
}

/**
 * Comentário por texto do cliente (tool save_evaluation_comment): anexa à
 * avaliação MAIS RECENTE da conversa, só quando ela ainda não tem
 * comentário — nunca cria avaliação sem nota (nota nunca inventada).
 */
export async function saveEvaluationComment({
  tenantId,
  conversationId,
  comment,
}: {
  tenantId: string;
  conversationId: string;
  comment: string;
}): Promise<'saved' | 'no-evaluation' | 'already-commented'> {
  const trimmed = comment.trim().slice(0, 1000);
  if (!trimmed) return 'no-evaluation';
  const latest = await prisma.evaluation.findFirst({
    where: { tenantId, conversationId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, comment: true },
  });
  if (!latest) return 'no-evaluation';
  if (latest.comment) return 'already-commented';
  await prisma.evaluation.update({ where: { id: latest.id }, data: { comment: trimmed } });
  return 'saved';
}

/** Texto da pergunta de nota enviada ao cliente (WhatsApp: número 1–5). */
export function evaluationAskText(
  type: EvaluationTypeKey,
  names?: { professionalName?: string | null; serviceName?: string | null },
): string {
  if (type === 'SERVICE' && names?.professionalName) {
    return `Como foi seu atendimento com ${names.professionalName}? Responda com uma nota de 1 a 5 (5 = excelente). ⭐`;
  }
  if (names?.serviceName) {
    return `Como foi seu atendimento de ${names.serviceName}? Responda com uma nota de 1 a 5 (5 = excelente). ⭐`;
  }
  return 'Como você avalia o atendimento? Responda com uma nota de 1 a 5 (5 = excelente). ⭐';
}

export const EVAL_THANKS_RECORDED =
  'Obrigado pela avaliação! ⭐ Se quiser, escreva em uma frase o que achou do atendimento.';
export const EVAL_THANKS_EDITED = 'Nota atualizada — obrigado! ⭐';
