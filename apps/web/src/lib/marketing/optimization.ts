// ─── Otimização pós-campanha (Marketing Autônomo) ──────────────────
// Indicadores REAIS calculados do banco: programadas/enviadas/entregues/
// falhas/respostas/descadastros + atribuição CONSERVADORA (agendamento ou
// pagamento vinculado ao contato até 7 dias após o envio). NUNCA afirma
// venda sem evidência — cada número tem origem explícita.
// Worker-safe (sem server-only/next/*).

import { prisma } from '@smartatende/database';

import type { AiChatProvider } from '@/lib/ai/provider';
import { getAiProvider } from '@/lib/ai/provider';
import { logAiUsage } from '@/lib/ai/agent-store';

export type CampaignAnalysis = {
  campaignId: string;
  channel: string;
  status: string;
  scheduledAt: Date | null;
  sentAt: Date | null;
  recipients: {
    total: number;
    sent: number;
    failed: number;
    optedOut: number;
    delivered: number;
    read: number;
    deliveryFailed: number;
  };
  /** Contatos distintos que responderam em até 24h após o envio. */
  replies24h: number;
  /** Opt-outs registrados nesta campanha (linhas OPTED_OUT + 131050). */
  optOuts: number;
  /** Atribuição conservadora: agendamento confirmado até 7 dias após. */
  attributedAppointments: number;
  /** Atribuição conservadora: pagamento PAID vinculado até 7 dias após. */
  attributedSales: number;
  attributedRevenueCents: number;
};

const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
const ATTRIBUTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Análise completa de UMA campanha (tudo escopado por tenant). */
export async function analyzeCampaignResults(
  tenantId: string,
  campaignId: string,
): Promise<CampaignAnalysis | null> {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, tenantId },
    select: {
      id: true,
      channel: true,
      status: true,
      scheduledAt: true,
      sentAt: true,
      recipients: {
        select: {
          contactId: true,
          status: true,
          messageId: true,
          sentAt: true,
        },
      },
    },
  });
  if (!campaign) return null;

  const byStatus = (status: string) =>
    campaign.recipients.filter((recipient) => recipient.status === status).length;

  const messageIds = campaign.recipients
    .map((recipient) => recipient.messageId)
    .filter((id): id is string => id !== null);
  const messages = messageIds.length
    ? await prisma.message.findMany({
        where: { externalId: { in: messageIds } },
        select: { deliveryStatus: true },
      })
    : [];

  const sentContactIds = campaign.recipients
    .filter((recipient) => recipient.status === 'SENT' && recipient.contactId)
    .map((recipient) => recipient.contactId as string);

  // Respostas: INBOUND do contato em até 24h após o envio da campanha.
  let replies24h = 0;
  const attributionEnd = campaign.sentAt
    ? new Date(campaign.sentAt.getTime() + ATTRIBUTION_WINDOW_MS)
    : null;
  if (campaign.sentAt && sentContactIds.length > 0) {
    const replyMessages = await prisma.message.findMany({
      where: {
        direction: 'INBOUND',
        deletedAt: null,
        createdAt: {
          gt: campaign.sentAt,
          lt: new Date(campaign.sentAt.getTime() + REPLY_WINDOW_MS),
        },
        conversation: { tenantId, contactId: { in: sentContactIds }, deletedAt: null },
      },
      select: { conversation: { select: { contactId: true } } },
      take: 500,
    });
    replies24h = new Set(replyMessages.map((message) => message.conversation.contactId)).size;
  }

  // Atribuição conservadora: evidência real vinculada ao contato.
  let attributedAppointments = 0;
  let attributedSales = 0;
  let attributedRevenueCents = 0;
  if (campaign.sentAt && attributionEnd && sentContactIds.length > 0) {
    [attributedAppointments, attributedSales] = await Promise.all([
      prisma.appointment.count({
        where: {
          tenantId,
          contactId: { in: sentContactIds },
          status: { in: ['CONFIRMED', 'COMPLETED'] },
          createdAt: { gte: campaign.sentAt, lte: attributionEnd },
        },
      }),
      prisma.payment
        .aggregate({
          where: {
            tenantId,
            contactId: { in: sentContactIds },
            status: 'PAID',
            paidAt: { gte: campaign.sentAt, lte: attributionEnd },
          },
          _count: { _all: true },
          _sum: { amountCents: true },
        })
        .then((result) => {
          attributedRevenueCents = result._sum.amountCents ?? 0;
          return result._count._all;
        }),
    ]);
  }

  return {
    campaignId: campaign.id,
    channel: campaign.channel,
    status: campaign.status,
    scheduledAt: campaign.scheduledAt,
    sentAt: campaign.sentAt,
    recipients: {
      total: campaign.recipients.length,
      sent: byStatus('SENT'),
      failed: byStatus('FAILED'),
      optedOut: byStatus('OPTED_OUT'),
      delivered: messages.filter((message) => message.deliveryStatus === 'DELIVERED').length,
      read: messages.filter((message) => message.deliveryStatus === 'READ').length,
      deliveryFailed: messages.filter((message) => message.deliveryStatus === 'FAILED').length,
    },
    replies24h,
    optOuts: byStatus('OPTED_OUT'),
    attributedAppointments,
    attributedSales,
    attributedRevenueCents,
  };
}

const RECOMMENDATION_PROMPT = `Você analisa os resultados REAIS de uma campanha de WhatsApp de uma empresa brasileira e recomenda melhorias para as próximas campanhas.

Responda APENAS com JSON válido, sem markdown: {"recommendations":["..."],"nextSteps":["..."]}

Regras:
- recommendations: até 4 frases curtas em pt-BR, cada uma acionável e baseada APENAS nos números fornecidos.
- nextSteps: até 3 próximos passos concretos para a empresa (ex.: "aprovar template na Meta para alcançar contatos fora da janela de 24h").
- NUNCA afirme que a campanha gerou vendas sem evidência nos números. Use linguagem honesta ("0 vendas atribuídas" quando for o caso).
- NUNCA invente métricas: trabalhe só com os dados fornecidos.`;

export type CampaignRecommendations = {
  recommendations: string[];
  nextSteps: string[];
};

/** Recomendações por LLM (chamada sob demanda, rate-limited na action). */
export async function generateCampaignRecommendations(
  tenantId: string,
  campaignId: string,
  input: { provider?: AiChatProvider } = {},
): Promise<CampaignRecommendations | null> {
  const analysis = await analyzeCampaignResults(tenantId, campaignId);
  if (!analysis) return null;
  if (analysis.recipients.sent === 0 && analysis.recipients.failed === 0) return null;

  let response;
  try {
    const provider = input.provider ?? (await getAiProvider());
    response = await provider.chatCompletion({
      messages: [
        { role: 'system', content: RECOMMENDATION_PROMPT },
        { role: 'user', content: JSON.stringify(analysis) },
      ],
      temperature: 0.4,
      maxTokens: 600,
      timeoutMs: 30_000,
    });
  } catch (error) {
    console.warn('[marketing] falha na recomendação de campanha:', error);
    return null;
  }

  const raw = response.content
    .trim()
    .replace(/^```json\s*/, '')
    .replace(/```$/, '')
    .trim();
  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    const recommendations = Array.isArray(json['recommendations'])
      ? json['recommendations']
          .filter((item): item is string => typeof item === 'string')
          .slice(0, 4)
      : [];
    const nextSteps = Array.isArray(json['nextSteps'])
      ? json['nextSteps'].filter((item): item is string => typeof item === 'string').slice(0, 3)
      : [];
    if (recommendations.length === 0 && nextSteps.length === 0) return null;
    return { recommendations, nextSteps };
  } catch {
    return null;
  }
}

/** Registra o uso do LLM sob o OWNER (padrão do projeto). */
export async function logMarketingUsage(
  tenantId: string,
  providerName: string,
  completionTokens: number,
): Promise<void> {
  const owner = await prisma.userTenant.findFirst({
    where: { tenantId, role: 'OWNER' },
    select: { userId: true },
  });
  if (!owner) {
    console.warn(`[marketing] tenant ${tenantId} sem OWNER — uso de IA não registrado.`);
    return;
  }
  try {
    await logAiUsage({
      tenantId,
      userId: owner.userId,
      conversationId: null,
      model: process.env.AI_MODEL ?? (providerName === 'openai' ? 'gpt-4o-mini' : 'deepseek-chat'),
      promptTokens: 0,
      completionTokens,
    });
  } catch (error) {
    console.warn('[marketing] falha ao registrar uso da IA:', error);
  }
}
