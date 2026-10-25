// ─── Configuração obrigatória da empresa (out/2026) ─────────────────
// Fonte de verdade PERSISTIDA do modal de configuração e dos dados que a
// IA usa (segmento, saudação, apresentação, regras de humano). Lib pura
// (sem server-only/Next): importada pelo layout RSC, pelas server actions
// e pelo atendimento (reply-core/agent-tools — o worker também roda).
//
// Regras de status (o backend decide SEMPRE — nunca o browser):
// - sem linha → NOT_CONFIGURED (o modal abre e pede a configuração);
// - qualquer edição → INCOMPLETE (completedAt anulado: fechar ou salvar
//   um passo NUNCA marca completo — só a revisão final valida);
// - COMPLETE só via completeCompanyConfig(), validando TODOS os
//   requisitos; requisito quebrado depois (ex.: FAQ apagada) degrada o
//   status EFETIVO para INCOMPLETE até nova revisão.

import { prisma, Prisma } from '@smartatende/database';

import type { CompanyProfile } from '@/lib/ai/prompt';
import {
  COMPANY_CONFIG_REQUIREMENT_LABELS,
  COMPANY_INFO_TITLES,
  type CompanyAiExtrasInput,
  type CompanyConfigOverview,
  type CompanyConfigRequirements,
  type CompanyConfigStatusKey,
  type CompanyIdentityInput,
} from '@/lib/company-config-shared';

// Re-exportados para os consumidores de servidor (o modal, que é client,
// importa direto do shared — nunca daqui, para não levar o Prisma junto).
export type {
  CompanyAiExtrasInput,
  CompanyConfigOverview,
  CompanyConfigRequirements,
  CompanyConfigStatusKey,
  CompanyIdentityInput,
};
export { COMPANY_CONFIG_REQUIREMENT_LABELS };
export type { CompanyProfile };

const IDENTITY_FIELDS = [
  'segment',
  'description',
  'website',
  'email',
  'phone',
  'address',
  'city',
  'state',
  'country',
] as const;

function segmentPresent(segment: string | null): boolean {
  return (segment ?? '').trim().length >= 2;
}

/** Requisitos do tenant HOJE (catálogo/agenda/FAQ reais + segmento). */
export async function getCompanyConfigRequirements(
  tenantId: string,
  segment: string | null,
): Promise<CompanyConfigRequirements> {
  const [services, agendaWindows, faqItems] = await Promise.all([
    prisma.service.count({ where: { tenantId, active: true, kind: { in: ['SERVICE', 'BOTH'] } } }),
    prisma.availabilityWindow.count({ where: { tenantId } }),
    prisma.faqItem.count({ where: { tenantId, active: true } }),
  ]);
  return {
    segment: segmentPresent(segment),
    services: services > 0,
    agenda: agendaWindows > 0,
    faq: faqItems > 0,
  };
}

function allRequirementsMet(requirements: CompanyConfigRequirements): boolean {
  return Object.values(requirements).every(Boolean);
}

/** Status EFETIVO do tenant: COMPLETE persistido só vale com os
 * requisitos ainda satisfeitos; sem linha → NOT_CONFIGURED. */
export async function getEffectiveCompanyConfigStatus(
  tenantId: string,
): Promise<CompanyConfigStatusKey> {
  const row = await prisma.companyConfig.findUnique({ where: { tenantId } });
  if (!row) return 'NOT_CONFIGURED';
  if (row.status !== 'COMPLETE') return row.status;
  const requirements = await getCompanyConfigRequirements(tenantId, row.segment);
  return allRequirementsMet(requirements) ? 'COMPLETE' : 'INCOMPLETE';
}

function toOverview(
  row: {
    segment: string | null;
    description: string | null;
    website: string | null;
    email: string | null;
    phone: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    country: string | null;
    aiGreeting: string | null;
    aiPresentation: string | null;
    humanTransferRules: string | null;
    status: CompanyConfigStatusKey;
  } | null,
  requirements: CompanyConfigRequirements,
  counts: CompanyConfigOverview['counts'],
  faq: CompanyConfigOverview['faq'],
): CompanyConfigOverview {
  const identity = {
    segment: row?.segment ?? null,
    description: row?.description ?? null,
    website: row?.website ?? null,
    email: row?.email ?? null,
    phone: row?.phone ?? null,
    address: row?.address ?? null,
    city: row?.city ?? null,
    state: row?.state ?? null,
    country: row?.country ?? null,
  };
  return {
    status: row
      ? row.status === 'COMPLETE' && !allRequirementsMet(requirements)
        ? 'INCOMPLETE'
        : row.status
      : 'NOT_CONFIGURED',
    persistedStatus: row?.status ?? null,
    identity,
    ai: {
      aiGreeting: row?.aiGreeting ?? null,
      aiPresentation: row?.aiPresentation ?? null,
      humanTransferRules: row?.humanTransferRules ?? null,
    },
    requirements,
    counts,
    faq,
  };
}

/** Tudo o que o modal precisa em UMA leitura (layout RSC → client). */
export async function getCompanyConfigOverview(tenantId: string): Promise<CompanyConfigOverview> {
  const [row, services, products, agendaWindows, professionals, faqItems, faq] = await Promise.all([
    prisma.companyConfig.findUnique({ where: { tenantId } }),
    prisma.service.count({ where: { tenantId, active: true, kind: { in: ['SERVICE', 'BOTH'] } } }),
    prisma.service.count({ where: { tenantId, active: true, kind: { in: ['PRODUCT', 'BOTH'] } } }),
    prisma.availabilityWindow.count({ where: { tenantId } }),
    prisma.professional.count({ where: { tenantId, active: true } }),
    prisma.faqItem.count({ where: { tenantId, active: true } }),
    prisma.faqItem.findMany({
      where: { tenantId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      take: 8,
      select: { id: true, question: true },
    }),
  ]);
  const requirements = await getCompanyConfigRequirements(tenantId, row?.segment ?? null);
  return toOverview(
    row,
    requirements,
    { services, products, agendaWindows, professionals, faqItems },
    faq,
  );
}

/** Passo 1: grava a identidade. Qualquer edição degrada para INCOMPLETE
 * (revisão anulada) — o cliente só vê COMPLETE após concluir de novo.
 * Sincronização (out/2026): com e-mail/telefone preenchidos, semeia o
 * item INFO 'Contato' do formulário de dados da empresa — SÓ quando o
 * item ainda não existe (one-way: nunca sobrescreve conteúdo manual). */
export async function upsertCompanyIdentity(
  tenantId: string,
  userId: string,
  input: CompanyIdentityInput,
): Promise<void> {
  const data = { ...input, status: 'INCOMPLETE' as const, completedAt: null, updatedById: userId };
  await prisma.$transaction(async (tx) => {
    await tx.companyConfig.upsert({
      where: { tenantId },
      create: { tenantId, ...data },
      update: data,
    });

    const contactParts = [
      input.email ? `E-mail: ${input.email}` : null,
      input.phone ? `Telefone: ${input.phone}` : null,
    ].filter((part): part is string => part !== null);
    if (contactParts.length === 0) return;

    const existing = await tx.agentKnowledgeItem.findFirst({
      where: { tenantId, kind: 'INFO', title: COMPANY_INFO_TITLES.contact },
      select: { id: true },
    });
    if (!existing) {
      await tx.agentKnowledgeItem.create({
        data: {
          tenantId,
          kind: 'INFO',
          title: COMPANY_INFO_TITLES.contact,
          content: contactParts.join(' · '),
          sortOrder: 0,
        },
      });
    }
  });
}

/**
 * Sincronização com o formulário "Dados da empresa para a IA" (out/2026):
 * grava SÓ description/address (os campos 'Sobre a empresa'/'Endereço' do
 * form) — mesmo contrato da identidade: edição degrada para INCOMPLETE e
 * anula a revisão; campo vazio limpa (NULL). O `db` opcional compõe
 * transações maiores (saveCompanyInfo). Os demais campos da identidade
 * NUNCA são tocados.
 */
export async function upsertCompanyIdentityPartial(
  tenantId: string,
  userId: string | null,
  patch: Pick<CompanyIdentityInput, 'description' | 'address'>,
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  const data = {
    description: patch.description,
    address: patch.address,
    status: 'INCOMPLETE' as const,
    completedAt: null,
    updatedById: userId,
  };
  await db.companyConfig.upsert({
    where: { tenantId },
    create: { tenantId, ...data },
    update: data,
  });
}

/** Passo 2: grava saudação/apresentação/regras de humano da IA. */
export async function upsertCompanyAiExtras(
  tenantId: string,
  userId: string,
  input: CompanyAiExtrasInput,
): Promise<void> {
  const data = { ...input, status: 'INCOMPLETE' as const, completedAt: null, updatedById: userId };
  await prisma.companyConfig.upsert({
    where: { tenantId },
    create: { tenantId, ...data },
    update: data,
  });
}

/**
 * Revisão final: valida TODOS os requisitos no backend e só então marca
 * COMPLETE (com completedAt). Com pendências devolve a lista — fechar o
 * modal NUNCA marca completo.
 */
export async function completeCompanyConfig(
  tenantId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; missing: Array<keyof CompanyConfigRequirements> }> {
  const row = await prisma.companyConfig.findUnique({ where: { tenantId } });
  const requirements = await getCompanyConfigRequirements(tenantId, row?.segment ?? null);
  const missing = (Object.keys(requirements) as Array<keyof CompanyConfigRequirements>).filter(
    (key) => !requirements[key],
  );
  if (missing.length > 0) return { ok: false, missing };

  await prisma.companyConfig.upsert({
    where: { tenantId },
    create: { tenantId, status: 'COMPLETE', completedAt: new Date(), updatedById: userId },
    update: { status: 'COMPLETE', completedAt: new Date(), updatedById: userId },
  });
  return { ok: true };
}

/** Perfil para a IA (prompt/tools). null = empresa não configurou nada. */
export async function getCompanyProfile(tenantId: string): Promise<CompanyProfile | null> {
  const row = await prisma.companyConfig.findUnique({
    where: { tenantId },
    select: {
      segment: true,
      description: true,
      website: true,
      email: true,
      phone: true,
      address: true,
      city: true,
      state: true,
      country: true,
      aiGreeting: true,
      aiPresentation: true,
      humanTransferRules: true,
    },
  });
  if (!row) return null;
  const profile: CompanyProfile = {
    segment: row.segment,
    description: row.description,
    website: row.website,
    email: row.email,
    phone: row.phone,
    address: row.address,
    city: row.city,
    state: row.state,
    country: row.country,
    aiGreeting: row.aiGreeting,
    aiPresentation: row.aiPresentation,
    humanTransferRules: row.humanTransferRules,
  };
  // Só retorna quando há ALGO útil cadastrado (senão null — o prompt
  // antigo sem perfil permanece igual para tenants que nunca usaram).
  const hasAny =
    IDENTITY_FIELDS.some((field) => profile[field]) ||
    profile.aiGreeting ||
    profile.aiPresentation ||
    profile.humanTransferRules;
  return hasAny ? profile : null;
}
