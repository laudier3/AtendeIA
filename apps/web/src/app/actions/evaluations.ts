'use server';

// ─── Resumo de avaliações por IA (espec. §5) ──────────────────────
// Apenas comentários REAIS entram no prompt (nunca notas inventadas); com
// amostra pequena (< 5) o resumo vem com o disclaimer explícito de que o
// tamanho da amostra não sustenta conclusões. Execução sob demanda, com
// auditoria e registro de uso da IA — nada é salvo em cache.

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { uuidSchema } from '@smartatende/validation';

import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { logAiUsage } from '@/lib/ai/agent-store';
import { getAiProvider } from '@/lib/ai/provider';
import { recordEvaluationAnswer, saveEvaluationComment } from '@/lib/evaluations/eval-core';
import { listRecentEvaluationComments } from '@/lib/evaluations/evaluations';
import { requestEvaluation } from '@/lib/evaluations/eval-request';

export type EvaluationSummaryState = {
  summary?: string;
  sampleSize?: number;
  /** true quando a amostra é pequena demais para conclusões (§5). */
  smallSample?: boolean;
  message?: string;
};

/** Abaixo disso o resumo ganha o disclaimer de limitação de amostra. */
const SMALL_SAMPLE_THRESHOLD = 5;

export async function summarizeEvaluationsAction(
  _prevState: EvaluationSummaryState,
): Promise<EvaluationSummaryState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para ver avaliações.' };
  }

  const comments = await listRecentEvaluationComments(user.tenant.id, 100);
  if (comments.length === 0) {
    return { message: 'Ainda não há comentários de clientes para resumir.' };
  }

  const lines = comments
    .slice()
    .reverse()
    .map((item) => `- nota ${item.rating}/5: "${item.comment}"`);
  const provider = await getAiProvider();

  try {
    const response = await provider.chatCompletion({
      temperature: 0.2,
      maxTokens: 400,
      messages: [
        {
          role: 'system',
          content:
            'Você resume avaliações de clientes para o DONO da empresa, em português do Brasil. ' +
            'Baseie-se APENAS nos comentários fornecidos: destaque elogios e críticas recorrentes em ' +
            'tópicos curtos (máx. 6), sem inventar nada que não esteja nos comentários. Comece com um ' +
            'parágrafo de 1–2 frases de visão geral.',
        },
        {
          role: 'user',
          content: `Comentários reais dos clientes:\n${lines.join('\n')}`,
        },
      ],
    });
    const summary = response.content.trim();

    try {
      await logAiUsage({
        tenantId: user.tenant.id,
        userId: user.id,
        conversationId: null,
        model: `summary:${provider.name}`,
        promptTokens: response.usage.promptTokens,
        completionTokens: response.usage.completionTokens,
      });
      await prisma.auditLog.create({
        data: {
          action: 'evaluations.summary',
          userId: user.id,
          tenantId: user.tenant.id,
          metadata: { sampleSize: comments.length },
        },
      });
    } catch (error) {
      console.warn('[avaliacoes] falha ao auditar resumo:', error);
    }

    return {
      summary,
      sampleSize: comments.length,
      smallSample: comments.length < SMALL_SAMPLE_THRESHOLD,
    };
  } catch (error) {
    console.error('[avaliacoes] falha ao gerar resumo com IA:', error);
    return { message: 'Não foi possível gerar o resumo agora. Tente novamente.' };
  }
}

/** Revalida o painel de avaliações (chamado ao responder convite do painel). */
export async function revalidateEvaluations(): Promise<void> {
  revalidatePath('/painel/avaliacoes', 'layout');
}

// ─── Avaliação PELO PAINEL (spec de evolução §4) ───────────────────
// "Encerrar conversa" cria o convite AI_SERVICE de canal PANEL; as
// estrelas da conversa respondem. Tudo escopado pelo tenant da sessão.

export type ResolveConversationState = { message?: string; ok?: boolean };
export type PanelRatingState = { message?: string; ok?: boolean };

/** Encerra a conversa e abre o convite de avaliação no painel (estrelas).
 * Idempotente: conversa já RESOLVED não recria convite (dedupe por chave). */
export async function resolveConversationAction(
  _prevState: ResolveConversationState,
  formData: FormData,
): Promise<ResolveConversationState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const conversationId = String(formData.get('conversationId') ?? '');
  if (!uuidSchema.safeParse(conversationId).success) {
    return { message: 'Conversa inválida.' };
  }
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, tenantId: user.tenant.id },
    select: { id: true, status: true },
  });
  if (!conversation) return { message: 'Conversa não encontrada.' };

  if (conversation.status !== 'RESOLVED') {
    await prisma.conversation.update({
      where: { id: conversationId },
      data: { status: 'RESOLVED' },
    });
  }

  // Convite de avaliação do atendimento (canal PAINEL — o widget de
  // estrelas faz a pergunta; nunca vira mensagem de WhatsApp).
  await requestEvaluation({
    type: 'AI_SERVICE',
    channel: 'PANEL',
    tenantId: user.tenant.id,
    conversationId,
  });
  await prisma.auditLog.create({
    data: {
      action: 'conversation.resolve_eval',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { conversationId },
    },
  });

  revalidatePath(`/painel/conversas/${conversationId}`, 'page');
  revalidateEvaluations();
  return { ok: true, message: 'Conversa encerrada.' };
}

/**
 * Registra a nota dada pelas estrelas do painel. O inviteId é validado
 * contra o tenant da sessão E canal PANEL PENDING (anti-IDOR: convite de
 * outro tenant/respondido é negado aqui). Comentário opcional é anexado
 * à avaliação recém-gravada.
 */
export async function recordPanelRatingAction(
  _prevState: PanelRatingState,
  formData: FormData,
): Promise<PanelRatingState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const inviteId = String(formData.get('inviteId') ?? '');
  const rating = Number(formData.get('rating') ?? 0);
  const comment = String(formData.get('comment') ?? '').trim();
  if (
    !uuidSchema.safeParse(inviteId).success ||
    !Number.isInteger(rating) ||
    rating < 1 ||
    rating > 5
  ) {
    return { message: 'Avaliação inválida.' };
  }

  const invite = await prisma.evaluationInvite.findFirst({
    where: { id: inviteId, tenantId: user.tenant.id, channel: 'PANEL' },
    select: {
      id: true,
      tenantId: true,
      dedupeKey: true,
      type: true,
      channel: true,
      conversationId: true,
      appointmentId: true,
      contactId: true,
      professionalId: true,
      serviceId: true,
      status: true,
      evaluationId: true,
      respondedAt: true,
      sentAt: true,
      invitedAt: true,
    },
  });
  if (!invite) return { message: 'Convite de avaliação não encontrado.' };

  const outcome = await recordEvaluationAnswer({ tenantId: user.tenant.id, invite, rating });
  if (outcome === 'already-answered') {
    return { message: 'Esta avaliação já foi registrada.' };
  }
  if (comment) {
    await saveEvaluationComment({
      tenantId: user.tenant.id,
      conversationId: invite.conversationId ?? '',
      comment,
    }).catch((error: unknown) => {
      console.warn('[avaliacoes] falha ao salvar comentário do painel:', error);
    });
  }
  await prisma.auditLog.create({
    data: {
      action: 'evaluation.panel_answer',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { inviteId, rating, edited: outcome === 'edited' },
    },
  });

  revalidateEvaluations();
  return { ok: true, message: 'Avaliação registrada. Obrigado!' };
}
