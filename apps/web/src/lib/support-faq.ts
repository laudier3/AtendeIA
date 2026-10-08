import 'server-only';

import { cache } from 'react';
import { prisma } from '@smartatende/database';

/**
 * FAQ do suporte do SaaS (tabela SupportFaqItem) — fonte única do chat de
 * suporte do painel e do editor /admin/faq. Modelo GLOBAL de propósito: é
 * a FAQ DO PRODUTO, não a FAQ de uma empresa (FaqItem é outra tabela).
 * As mutações vivem nas server actions do admin (requireSuperAdmin por
 * action); aqui só a camada de dados.
 */

export type SupportFaqItemRow = {
  id: string;
  question: string;
  answer: string;
  active: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

/** Itens ATIVOS na ordem de exibição (chips do widget e prompt do chat).
 * React cache: uma leitura por request; a edição no /admin/faq vale na
 * próxima navegação (painel é force-dynamic). */
export const listSupportFaqItems = cache(async (): Promise<SupportFaqItemRow[]> => {
  return prisma.supportFaqItem.findMany({
    where: { active: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
});

/** Cria item da FAQ de suporte (sortOrder = fim da lista atual). */
export async function createSupportFaqItem(input: {
  question: string;
  answer: string;
}): Promise<SupportFaqItemRow> {
  const max = await prisma.supportFaqItem.aggregate({ _max: { sortOrder: true } });
  return prisma.supportFaqItem.create({
    data: {
      question: input.question,
      answer: input.answer,
      sortOrder: (max._max.sortOrder ?? -1) + 1,
    },
  });
}

/** Edita pergunta/resposta de um item (nunca toca sortOrder/active). */
export async function updateSupportFaqItem(input: {
  id: string;
  question: string;
  answer: string;
}): Promise<SupportFaqItemRow | null> {
  const existing = await prisma.supportFaqItem.findUnique({ where: { id: input.id } });
  if (!existing) return null;
  return prisma.supportFaqItem.update({
    where: { id: input.id },
    data: { question: input.question, answer: input.answer },
  });
}

/** Ativa/desativa um item (desativar tira do widget e do prompt na hora). */
export async function setSupportFaqItemActive(
  id: string,
  active: boolean,
): Promise<SupportFaqItemRow | null> {
  const existing = await prisma.supportFaqItem.findUnique({ where: { id } });
  if (!existing) return null;
  return prisma.supportFaqItem.update({ where: { id }, data: { active } });
}

/** Apaga um item de vez (o admin confirma antes de chamar). */
export async function deleteSupportFaqItem(id: string): Promise<boolean> {
  const existing = await prisma.supportFaqItem.findUnique({ where: { id } });
  if (!existing) return false;
  await prisma.supportFaqItem.delete({ where: { id } });
  return true;
}
