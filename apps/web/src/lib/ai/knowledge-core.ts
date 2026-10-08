// ─── Conhecimento da IA: FAQ + políticas/regras (evolução da IA) ──
// Alimentação no painel das tools EXISTENTES get_faq / get_business_info:
// o editor é só a UI — a IA consulta em tempo real por function calling
// (anti-alucinação, spec §5/§8). Lib pura (sem server-only/Next):
// importada pela página RSC e pela server action. Toda escrita escopada
// por tenantId do servidor — nunca de parâmetro do client.

import { prisma } from '@smartatende/database';

export type FaqItemInput = { question: string; answer: string };
export type PolicyItemInput = { title: string; content: string };

/** Cap do editor (o mesmo espírito do cap de serviços da empresa). */
export const MAX_FAQ_ITEMS = 100;
export const MAX_POLICY_ITEMS = 100;

/** FAQ ativa do tenant para o pré-preenchimento do formulário. */
export async function listFaqItems(tenantId: string): Promise<FaqItemInput[]> {
  const items = await prisma.faqItem.findMany({
    where: { tenantId, active: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { question: true, answer: true },
  });
  return items.map((item) => ({ question: item.question, answer: item.answer }));
}

/**
 * FAQ = replace completo (a lista do formulário é a fonte da verdade —
 * mesmo padrão dos serviços da empresa). Itens antigos são removidos de
 * fato: a FAQ do painel substitui o seed e não há outra origem.
 */
export async function saveFaqItems(tenantId: string, items: FaqItemInput[]): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.faqItem.deleteMany({ where: { tenantId } });
    if (items.length > 0) {
      await tx.faqItem.createMany({
        data: items.map((item, index) => ({
          tenantId,
          question: item.question.trim(),
          answer: item.answer.trim(),
          active: true,
          sortOrder: index,
        })),
      });
    }
  });
}

/** Políticas e regras do tenant (kinds POLICY/RULE) — pré-preenchimento. */
export async function listPolicyItems(tenantId: string): Promise<PolicyItemInput[]> {
  const items = await prisma.agentKnowledgeItem.findMany({
    where: { tenantId, kind: { in: ['POLICY', 'RULE'] } },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { title: true, content: true },
  });
  return items.map((item) => ({ title: item.title, content: item.content }));
}

/**
 * Políticas/regras = replace SÓ de POLICY/RULE. Itens INFO (dados da
 * empresa — COMPANY_INFO_TITLES e quaisquer outros) NUNCA são tocados:
 * o formulário de empresa é o dono deles (company-info-core). O
 * formulário não distingue política de regra — itens novos nascem como
 * RULE (o kind genérico; get_business_info consulta os dois).
 */
export async function savePolicyItems(tenantId: string, items: PolicyItemInput[]): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.agentKnowledgeItem.deleteMany({
      where: { tenantId, kind: { in: ['POLICY', 'RULE'] } },
    });
    if (items.length > 0) {
      await tx.agentKnowledgeItem.createMany({
        data: items.map((item, index) => ({
          tenantId,
          kind: 'RULE',
          title: item.title.trim(),
          content: item.content.trim(),
          active: true,
          sortOrder: index,
        })),
      });
    }
  });
}
