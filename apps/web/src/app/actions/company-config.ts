'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@smartatende/database';

import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { saveAgent } from '@/lib/ai/agent-store';
import { MAX_FAQ_ITEMS, saveFaqItems } from '@/lib/ai/knowledge-core';
import {
  completeCompanyConfig,
  getCompanyConfigOverview,
  getEffectiveCompanyConfigStatus,
  upsertCompanyAiExtras,
  upsertCompanyIdentity,
  type CompanyConfigOverview,
  type CompanyConfigStatusKey,
} from '@/lib/company-config-core';

/**
 * Server Actions da configuração obrigatória da empresa (modal de 6
 * passos). Permissão revalidada no SERVIDOR e tenant da sessão — o client
 * nunca informa escopo. Fechar NUNCA marca completo: só a revisão final
 * (completeCompanyConfig) valida os requisitos no backend.
 */

export type CompanyConfigState = {
  errors?: { [field: string]: string[] };
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
  /** Overview fresco para o modal re-renderizar (fonte: backend). */
  overview?: CompanyConfigOverview;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

const identitySchema = z.object({
  segment: z
    .string()
    .trim()
    .min(2, 'Informe o segmento (mín. 2 caracteres).')
    .max(80, 'Segmento muito longo.'),
  // Limites alinhados com o companyInfoSchema (sincronização out/2026):
  // description/address são os MESMOS campos do form "Sobre a empresa"/
  // "Endereço" — o teto maior prevalece para nunca rejeitar dado válido.
  description: z.string().trim().max(2000, 'Descrição muito longa.').optional().or(z.literal('')),
  website: z.string().trim().max(200, 'Site muito longo.').optional().or(z.literal('')),
  email: z
    .union([
      z.literal(''),
      z.string().trim().email('E-mail inválido.').max(120, 'E-mail muito longo.'),
    ])
    .optional(),
  phone: z.string().trim().max(30, 'Telefone muito longo.').optional().or(z.literal('')),
  address: z.string().trim().max(300, 'Endereço muito longo.').optional().or(z.literal('')),
  city: z.string().trim().max(80, 'Cidade muito longa.').optional().or(z.literal('')),
  state: z.string().trim().max(50, 'Estado muito longo.').optional().or(z.literal('')),
  country: z.string().trim().max(50, 'País muito longo.').optional().or(z.literal('')),
});

// Mesmo contrato do editor de personalidade (actions/agent.ts) — reutiliza
// saveAgent; os 3 extras vão para CompanyConfig.
const aiSchema = z.object({
  name: z.string().trim().min(2, 'Nome muito curto.').max(80, 'Nome muito longo.'),
  personality: z
    .string()
    .trim()
    .min(2, 'Personalidade muito curta.')
    .max(200, 'Personalidade muito longa.'),
  tone: z.string().trim().min(2, 'Tom muito curto.').max(200, 'Tom muito longo.'),
  language: z.string().trim().min(2, 'Idioma muito curto.').max(30, 'Idioma muito longo.'),
  objective: z.string().trim().min(2, 'Objetivo muito curto.').max(1000, 'Objetivo muito longo.'),
  useEmojis: z.boolean(),
  responseLength: z.enum(['curto', 'medio', 'longo']),
  aiGreeting: z.string().trim().max(500, 'Saudação muito longa.').optional().or(z.literal('')),
  aiPresentation: z
    .string()
    .trim()
    .max(2000, 'Apresentação muito longa.')
    .optional()
    .or(z.literal('')),
  humanTransferRules: z
    .string()
    .trim()
    .max(2000, 'Regras muito longas.')
    .optional()
    .or(z.literal('')),
});

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Só os 3 extras da IA — card da página Dados da empresa (mesmos limites
 * do aiSchema do passo 2 do modal). */
const aiExtrasSchema = z.object({
  aiGreeting: z.string().trim().max(500, 'Saudação muito longa.').optional().or(z.literal('')),
  aiPresentation: z
    .string()
    .trim()
    .max(2000, 'Apresentação muito longa.')
    .optional()
    .or(z.literal('')),
  humanTransferRules: z
    .string()
    .trim()
    .max(2000, 'Regras muito longas.')
    .optional()
    .or(z.literal('')),
});

async function auditConfigUpdate(userId: string, tenantId: string, step: string): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: { action: 'company_config.update', userId, tenantId, metadata: { step } },
    });
  } catch (error) {
    console.warn('[painel] falha ao auditar configuração da empresa:', error);
  }
}

/** Passo 1: identidade da empresa (segmento obrigatório). */
export async function saveCompanyIdentityAction(
  _prevState: CompanyConfigState,
  formData: FormData,
): Promise<CompanyConfigState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = identitySchema.safeParse({
    segment: formData.get('segment'),
    description: formData.get('description'),
    website: formData.get('website'),
    email: formData.get('email'),
    phone: formData.get('phone'),
    address: formData.get('address'),
    city: formData.get('city'),
    state: formData.get('state'),
    country: formData.get('country'),
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  try {
    await upsertCompanyIdentity(user.tenant.id, user.id, {
      segment: emptyToNull(parsed.data.segment),
      description: emptyToNull(parsed.data.description ?? ''),
      website: emptyToNull(parsed.data.website ?? ''),
      email: emptyToNull(parsed.data.email ?? ''),
      phone: emptyToNull(parsed.data.phone ?? ''),
      address: emptyToNull(parsed.data.address ?? ''),
      city: emptyToNull(parsed.data.city ?? ''),
      state: emptyToNull(parsed.data.state ?? ''),
      country: emptyToNull(parsed.data.country ?? ''),
    });
  } catch (error) {
    console.error('[painel] falha ao salvar identidade da empresa:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  await auditConfigUpdate(user.id, user.tenant.id, 'identidade');
  revalidatePath('/painel/configuracoes');
  revalidatePath('/painel/configuracoes/empresa');
  return {
    ok: true,
    message: 'Identidade salva.',
    overview: await getCompanyConfigOverview(user.tenant.id),
  };
}

/** Passo 2: personalidade/comportamento da IA + saudação/apresentação. */
export async function saveCompanyAiAction(
  _prevState: CompanyConfigState,
  formData: FormData,
): Promise<CompanyConfigState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = aiSchema.safeParse({
    name: formData.get('name'),
    personality: formData.get('personality'),
    tone: formData.get('tone'),
    language: formData.get('language'),
    objective: formData.get('objective'),
    // Checkbox só existe no FormData quando marcado.
    useEmojis: formData.get('useEmojis') === 'on',
    responseLength: formData.get('responseLength'),
    aiGreeting: formData.get('aiGreeting'),
    aiPresentation: formData.get('aiPresentation'),
    humanTransferRules: formData.get('humanTransferRules'),
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  try {
    await saveAgent(user.tenant.id, {
      name: parsed.data.name,
      personality: parsed.data.personality,
      tone: parsed.data.tone,
      language: parsed.data.language,
      objective: parsed.data.objective,
      useEmojis: parsed.data.useEmojis,
      responseLength: parsed.data.responseLength,
    });
    await upsertCompanyAiExtras(user.tenant.id, user.id, {
      aiGreeting: emptyToNull(parsed.data.aiGreeting ?? ''),
      aiPresentation: emptyToNull(parsed.data.aiPresentation ?? ''),
      humanTransferRules: emptyToNull(parsed.data.humanTransferRules ?? ''),
    });
  } catch (error) {
    console.error('[painel] falha ao salvar comportamento da IA:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  await auditConfigUpdate(user.id, user.tenant.id, 'ia');
  revalidatePath('/painel/ia/agente');
  revalidatePath('/painel/ia');
  return {
    ok: true,
    message: 'Comportamento da IA salvo.',
    overview: await getCompanyConfigOverview(user.tenant.id),
  };
}

/** Saudação/apresentação/regras de humano da IA — card da página Dados da
 * empresa (sincronização out/2026): MESMA fonte do passo 2 do modal
 * (CompanyConfig). Editar degrada a revisão para INCOMPLETE. */
export async function saveCompanyAiExtrasAction(
  _prevState: CompanyConfigState,
  formData: FormData,
): Promise<CompanyConfigState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = aiExtrasSchema.safeParse({
    aiGreeting: formData.get('aiGreeting'),
    aiPresentation: formData.get('aiPresentation'),
    humanTransferRules: formData.get('humanTransferRules'),
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  try {
    await upsertCompanyAiExtras(user.tenant.id, user.id, {
      aiGreeting: emptyToNull(parsed.data.aiGreeting ?? ''),
      aiPresentation: emptyToNull(parsed.data.aiPresentation ?? ''),
      humanTransferRules: emptyToNull(parsed.data.humanTransferRules ?? ''),
    });
  } catch (error) {
    console.error('[painel] falha ao salvar saudação/apresentação da IA:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  await auditConfigUpdate(user.id, user.tenant.id, 'ia-extras');
  revalidatePath('/painel/configuracoes/empresa');
  revalidatePath('/painel/configuracoes');
  return {
    ok: true,
    message: 'Saudação e apresentação salvas. A IA já usa no atendimento.',
    overview: await getCompanyConfigOverview(user.tenant.id),
  };
}

/** Passo 5: adiciona UMA pergunta à FAQ existente (mesmo catálogo e
 * limites do editor /painel/ia/conhecimento — nunca uma segunda fonte). */
export async function addCompanyFaqItemAction(
  _prevState: CompanyConfigState,
  formData: FormData,
): Promise<CompanyConfigState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = z
    .object({
      question: z.string().trim().min(2, 'Pergunta muito curta.').max(300, 'Pergunta muito longa.'),
      answer: z.string().trim().min(1, 'Resposta vazia.').max(2000, 'Resposta muito longa.'),
    })
    .safeParse({ question: formData.get('question'), answer: formData.get('answer') });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  try {
    const existing = await prisma.faqItem.findMany({
      where: { tenantId: user.tenant.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { question: true, answer: true },
    });
    if (existing.length >= MAX_FAQ_ITEMS) {
      return { ok: false, message: `Limite de ${MAX_FAQ_ITEMS} perguntas atingido.` };
    }
    await saveFaqItems(user.tenant.id, [
      ...existing.map((item) => ({ question: item.question, answer: item.answer })),
      parsed.data,
    ]);
  } catch (error) {
    console.error('[painel] falha ao adicionar FAQ:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  await auditConfigUpdate(user.id, user.tenant.id, 'faq');
  revalidatePath('/painel/ia/conhecimento');
  revalidatePath('/painel/ia');
  return {
    ok: true,
    message: 'Pergunta adicionada à FAQ.',
    overview: await getCompanyConfigOverview(user.tenant.id),
  };
}

/** Revisão final: backend valida TUDO e marca COMPLETE (ou lista as
 * pendências). Fechar o modal jamais marca completo. */
export async function completeCompanyConfigAction(
  _prevState: CompanyConfigState,
  _formData: FormData,
): Promise<CompanyConfigState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const result = await completeCompanyConfig(user.tenant.id, user.id);
  if (!result.ok) {
    return {
      ok: false,
      message: `Ainda faltam: ${result.missing
        .map((key) => {
          const labels: Record<string, string> = {
            segment: 'segmento da empresa',
            services: '1 serviço ativo no catálogo',
            agenda: '1 horário de atendimento na agenda',
            faq: '1 pergunta na FAQ',
          };
          return labels[key];
        })
        .join(', ')}.`,
    };
  }

  await auditConfigUpdate(user.id, user.tenant.id, 'complete');
  revalidatePath('/painel/configuracoes');
  revalidatePath('/painel/configuracoes/empresa');
  return {
    ok: true,
    message: 'Configuração concluída! Sua IA já usa esses dados no atendimento.',
    overview: await getCompanyConfigOverview(user.tenant.id),
  };
}

/** Status EFETIVO no backend — usado pelo timer de 5 min do modal
 * (300000 ms): reabre enquanto a configuração não estiver completa. */
export async function checkCompanyConfigStatusAction(): Promise<{
  status: CompanyConfigStatusKey;
}> {
  const user = await getCurrentUser();
  if (!user) return { status: 'COMPLETE' };
  return { status: await getEffectiveCompanyConfigStatus(user.tenant.id) };
}
