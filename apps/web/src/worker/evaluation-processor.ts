// ─── Processador da fila de avaliações ─────────────────────────────
// Envia a pergunta de nota ao cliente (BOOKING/SERVICE). Regras:
// - só pergunta convite PENDING, sem avaliação e com sentAt null (o jobId
//   = inviteId já deduplica; isto é defesa em profundidade);
// - Meta: só dentro da janela de 24h desde a última mensagem inbound —
//   fora dela o convite continua PENDING e a pergunta é adiada para a
//   PRÓXIMA mensagem do cliente (reply-core faz o envio no inbound);
// - Evolution (Baileys): envia a qualquer momento;
// - envio protegido por checkAiSendAllowed dentro de sendReplyAndPersist
//   (a pergunta nunca disputa a conversa com o humano).

import { prisma } from '@smartatende/database';

import { evaluationAskText, markInviteSent } from '@/lib/evaluations/eval-core';
import { MARKETING_WINDOW_MS } from '@/lib/whatsapp/campaign-core';
import { loadEvolutionReplyChannel, loadMetaReplyChannel } from '@/lib/whatsapp/reply-channel';
import { sendReplyAndPersist } from '@/lib/whatsapp/reply-core';

export type EvaluationJobInput = { data: { inviteId: string } };

export function createEvaluationProcessor() {
  return async (job: EvaluationJobInput) => {
    const invite = await prisma.evaluationInvite.findUnique({
      where: { id: job.data.inviteId },
      include: {
        conversation: {
          select: {
            id: true,
            tenantId: true,
            connectionId: true,
            evolutionInstanceId: true,
            contact: { select: { phone: true } },
          },
        },
        professional: { select: { name: true } },
        service: { select: { name: true } },
      },
    });
    if (!invite || invite.status !== 'PENDING' || invite.evaluationId || invite.sentAt) {
      return { skipped: 'not-pending' };
    }
    // Convites de PAINEL são respondidos pelas estrelas do painel — nunca
    // viram mensagem de WhatsApp.
    if (invite.channel !== 'WHATSAPP') {
      return { skipped: 'panel-channel' };
    }

    const conversation = invite.conversation;
    if (!conversation || !conversation.contact.phone) {
      return { skipped: 'no-conversation' };
    }

    // Meta (connectionId sem instância Evolution): janela de 24h desde a
    // última mensagem inbound do cliente — fora dela a Meta recusa o envio
    // e a política exige janela aberta. O convite fica PENDING (adiado).
    if (conversation.connectionId && !conversation.evolutionInstanceId) {
      const lastInbound = await prisma.message.findFirst({
        where: { conversationId: conversation.id, direction: 'INBOUND' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const sinceLastInbound = lastInbound
        ? Date.now() - lastInbound.createdAt.getTime()
        : Number.POSITIVE_INFINITY;
      if (sinceLastInbound > MARKETING_WINDOW_MS) {
        return { skipped: 'meta-window' };
      }
    }

    const loaded = conversation.evolutionInstanceId
      ? await loadEvolutionReplyChannel(conversation.evolutionInstanceId)
      : await loadMetaReplyChannel(conversation.connectionId ?? '');
    if ('skip' in loaded) return { skipped: loaded.skip };
    const channel = loaded.channel;

    // Anti-IDOR: a conversa do convite tem que ser do MESMO tenant do canal.
    if (conversation.tenantId !== channel.tenantId) {
      return { skipped: 'tenant-mismatch' };
    }

    const body = evaluationAskText(invite.type, {
      professionalName: invite.professional?.name ?? null,
      serviceName: invite.service?.name ?? null,
    });

    const sentId = await sendReplyAndPersist({
      channel,
      to: conversation.contact.phone,
      tenantId: channel.tenantId,
      conversationId: conversation.id,
      body,
      status: 'OPEN',
    });
    if (sentId.startsWith('skip:')) return { skipped: sentId };

    // Pergunta enviada e persistida: a partir daqui a captura aceita a
    // resposta do cliente (nunca antes).
    await markInviteSent(invite.id);
    return { id: sentId };
  };
}
