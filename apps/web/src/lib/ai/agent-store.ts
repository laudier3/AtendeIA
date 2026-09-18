import { prisma } from '@smartatende/database';

/**
 * Store do agente + uso de IA SEM `server-only` — usado tanto pela rota
 * do chat de IA quanto pelo worker de respostas do WhatsApp (o bundle
 * esbuild não pode importar server-only).
 */

export type TenantAgent = {
  name: string;
  personality: string;
  tone: string;
  language: string;
  objective: string;
  model: string | null;
  temperature: number | null;
};

/** Consumo de tokens do LLM por tenant (spec §35: medir uso da IA). */
export async function logAiUsage(input: {
  tenantId: string;
  userId: string;
  conversationId: string | null;
  model: string;
  promptTokens: number;
  completionTokens: number;
}): Promise<void> {
  await prisma.aIUsage.create({
    data: {
      tenantId: input.tenantId,
      userId: input.userId,
      conversationId: input.conversationId,
      model: input.model,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
    },
  });
}

/**
 * Agente ativo do tenant — get-or-create no 1º acesso com um default
 * honesto a partir do nome da empresa (a edição fina chega na Fase 5).
 */
export async function getOrCreateDefaultAgent(
  tenantId: string,
  tenantName: string,
): Promise<TenantAgent> {
  const existing = await prisma.aIAgent.findFirst({
    where: { tenantId, active: true },
    orderBy: { createdAt: 'asc' },
  });
  if (existing) return existing;

  return prisma.aIAgent.create({
    data: {
      tenantId,
      name: `Assistente da ${tenantName}`,
      personality: 'amigável e prestativa',
      tone: 'profissional e acolhedor',
      language: 'pt-BR',
      objective: `Atender clientes e visitantes de ${tenantName}, tirar dúvidas sobre o atendimento e encaminhar para um humano quando necessário.`,
    },
  });
}
