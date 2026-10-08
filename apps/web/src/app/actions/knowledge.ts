'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@smartatende/database';

import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import {
  MAX_FAQ_ITEMS,
  MAX_POLICY_ITEMS,
  saveFaqItems,
  savePolicyItems,
} from '@/lib/ai/knowledge-core';

/**
 * Server Actions do editor "Conhecimento da IA" (FAQ + políticas/regras).
 * Permissão revalidada no SERVIDOR e tenant da sessão — o client nunca
 * informa escopo. As listas chegam serializadas em JSON (padrão
 * servicesJson do formulário de empresa) e cada linha é validada por
 * Zod antes do replace completo no banco.
 */

export type KnowledgeState = {
  errors?: { itemsJson?: string[] };
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

const faqItemSchema = z.object({
  question: z.string().trim().min(2, 'Pergunta muito curta.').max(300, 'Pergunta muito longa.'),
  answer: z.string().trim().min(1, 'Resposta vazia.').max(2000, 'Resposta muito longa.'),
});

const policyItemSchema = z.object({
  title: z.string().trim().min(2, 'Título muito curto.').max(120, 'Título muito longo.'),
  content: z.string().trim().min(1, 'Conteúdo vazio.').max(2000, 'Conteúdo muito longo.'),
});

/** Parse + validação da lista serializada (erro vira mensagem única). */
function parseList<T>(
  raw: FormDataEntryValue | null,
  schema: z.ZodType<T>,
  max: number,
  invalidMessage: string,
): { ok: true; items: T[] } | { ok: false; message: string } {
  let data: unknown;
  try {
    data = JSON.parse(String(raw ?? '[]'));
  } catch {
    return { ok: false, message: 'Lista inválida. Recarregue a página.' };
  }
  const list = z.array(schema).max(max, `Muitos itens (máx. ${max})`).safeParse(data);
  if (!list.success) return { ok: false, message: invalidMessage };
  return { ok: true, items: list.data };
}

async function auditKnowledgeUpdate(
  userId: string,
  tenantId: string,
  section: 'faq' | 'policies',
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: { action: 'knowledge.update', userId, tenantId, metadata: { section } },
    });
  } catch (error) {
    console.warn('[painel] falha ao auditar conhecimento da IA:', error);
  }
}

export async function saveFaqAction(
  _prevState: KnowledgeState,
  formData: FormData,
): Promise<KnowledgeState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = parseList(
    formData.get('itemsJson'),
    faqItemSchema,
    MAX_FAQ_ITEMS,
    'Revise a FAQ: pergunta (2–300 caracteres) e resposta (até 2000) obrigatórias.',
  );
  if (!parsed.ok) return { errors: { itemsJson: [parsed.message] } };

  try {
    await saveFaqItems(user.tenant.id, parsed.items);
  } catch (error) {
    console.error('[painel] falha ao salvar FAQ da IA:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  await auditKnowledgeUpdate(user.id, user.tenant.id, 'faq');
  revalidatePath('/painel/ia/conhecimento');
  revalidatePath('/painel/ia');
  return { ok: true, message: 'FAQ salva. A IA já usa essas respostas no atendimento.' };
}

export async function savePoliciesAction(
  _prevState: KnowledgeState,
  formData: FormData,
): Promise<KnowledgeState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = parseList(
    formData.get('itemsJson'),
    policyItemSchema,
    MAX_POLICY_ITEMS,
    'Revise as políticas: título (2–120 caracteres) e conteúdo (até 2000) obrigatórios.',
  );
  if (!parsed.ok) return { errors: { itemsJson: [parsed.message] } };

  try {
    await savePolicyItems(user.tenant.id, parsed.items);
  } catch (error) {
    console.error('[painel] falha ao salvar políticas da IA:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  await auditKnowledgeUpdate(user.id, user.tenant.id, 'policies');
  revalidatePath('/painel/ia/conhecimento');
  revalidatePath('/painel/ia');
  return { ok: true, message: 'Políticas salvas. A IA já as aplica no atendimento.' };
}
