// ─── Dados da empresa para a IA (Fase 9) ─────────────────────────
// Formulário estruturado "dados da empresa" → tools EXISTENTES
// (get_services, get_business_info, get_working_hours): o formulário é
// só a UI/alimentação — a IA consulta em tempo real por function
// calling (anti-alucinação, spec §33). Lib pura (sem server-only/Next):
// importada pela página RSC e pela server action. Toda escrita escopada
// por tenantId do servidor.

import { prisma } from '@smartatende/database';

/** Títulos FIXOS dos itens INFO da empresa — o upsert é por título.
 * Só estes 4 títulos pertencem ao formulário; outros itens INFO do
 * tenant (seed/manual) NUNCA são tocados. */
export const COMPANY_INFO_TITLES = {
  about: 'Sobre a empresa',
  address: 'Endereço',
  paymentMethods: 'Formas de pagamento',
  contact: 'Contato',
} as const;

export type CompanyServiceInput = {
  name: string;
  description?: string | null;
  priceCents?: number | null;
  durationMinutes?: number | null;
};

export type CompanyInfoInput = {
  about: string;
  address: string;
  workingHours: string;
  paymentMethods: string;
  contact: string;
  services: CompanyServiceInput[];
};

/** Estado atual dos dados da empresa (pré-preenchimento do formulário). */
export async function getCompanyInfo(tenantId: string): Promise<CompanyInfoInput> {
  const [tenant, services, infoItems] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { workingHours: true } }),
    prisma.service.findMany({
      where: { tenantId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { name: true, description: true, priceCents: true, durationMinutes: true },
    }),
    prisma.agentKnowledgeItem.findMany({
      where: { tenantId, kind: 'INFO', title: { in: Object.values(COMPANY_INFO_TITLES) } },
      select: { title: true, content: true },
    }),
  ]);

  const contentByTitle = new Map(infoItems.map((item) => [item.title, item.content]));

  return {
    about: contentByTitle.get(COMPANY_INFO_TITLES.about) ?? '',
    address: contentByTitle.get(COMPANY_INFO_TITLES.address) ?? '',
    paymentMethods: contentByTitle.get(COMPANY_INFO_TITLES.paymentMethods) ?? '',
    contact: contentByTitle.get(COMPANY_INFO_TITLES.contact) ?? '',
    workingHours: tenant?.workingHours ?? '',
    services: services.map((service) => ({
      name: service.name,
      description: service.description ?? '',
      priceCents: service.priceCents,
      durationMinutes: service.durationMinutes,
    })),
  };
}

/**
 * Grava os dados da empresa em UMA transação:
 * - INFO por título (findFirst + update/create; campo vazio → active
 *   false — nunca apaga o item de outras origens);
 * - horários direto no Tenant (tool get_working_hours);
 * - serviços = replace completo (deleteMany + createMany, sortOrder =
 *   índice, active true — a lista do formulário é a fonte da verdade).
 */
export async function saveCompanyInfo(tenantId: string, input: CompanyInfoInput): Promise<void> {
  await prisma.$transaction(async (tx) => {
    for (const [field, title] of Object.entries(COMPANY_INFO_TITLES) as [
      keyof typeof COMPANY_INFO_TITLES,
      string,
    ][]) {
      const content = input[field].trim();
      const existing = await tx.agentKnowledgeItem.findFirst({
        where: { tenantId, kind: 'INFO', title },
        select: { id: true },
      });
      if (existing) {
        await tx.agentKnowledgeItem.update({
          where: { id: existing.id },
          // Vazio desativa SEM apagar — conteúdo preservado para reativar.
          data: content ? { content, active: true } : { active: false },
        });
      } else if (content) {
        await tx.agentKnowledgeItem.create({
          data: { tenantId, kind: 'INFO', title, content, sortOrder: 0 },
        });
      }
    }

    await tx.tenant.update({
      where: { id: tenantId },
      data: { workingHours: input.workingHours.trim() || null },
    });

    await tx.service.deleteMany({ where: { tenantId } });
    if (input.services.length > 0) {
      await tx.service.createMany({
        data: input.services.map((service, index) => ({
          tenantId,
          name: service.name.trim(),
          description: service.description?.trim() || null,
          priceCents: service.priceCents ?? null,
          durationMinutes: service.durationMinutes ?? null,
          active: true,
          sortOrder: index,
        })),
      });
    }
  });
}
