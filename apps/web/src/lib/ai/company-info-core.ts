// ─── Dados da empresa para a IA (Fase 9 + sincronização out/2026) ──
// Formulário estruturado "dados da empresa" → tools EXISTENTES
// (get_services, get_business_info, get_working_hours): o formulário é
// só a UI/alimentação — a IA consulta em tempo real por function
// calling (anti-alucinação, spec §33). Lib pura (sem server-only/Next):
// importada pela página RSC e pela server action. Toda escrita escopada
// por tenantId do servidor.
//
// SINCRONIZAÇÃO (out/2026): 'Sobre a empresa' e 'Endereço' NÃO são mais
// itens INFO próprios — o CompanyConfig (mesma fonte do modal de
// configuração obrigatória) é o dono de description/address. Só
// 'Formas de pagamento' e 'Contato' continuam como INFO por título fixo.

import { prisma } from '@smartatende/database';

import { upsertCompanyIdentityPartial } from '@/lib/company-config-core';
import { COMPANY_INFO_TITLES } from '@/lib/company-config-shared';

// Re-export para consumidores existentes (tool do agente, testes).
export { COMPANY_INFO_TITLES };

export type CompanyInfoInput = {
  about: string;
  address: string;
  workingHours: string;
  paymentMethods: string;
  contact: string;
};

/** Estado atual dos dados da empresa (pré-preenchimento do formulário).
 * 'Sobre a empresa'/'Endereço' vêm de CompanyConfig (MESMA fonte do modal
 * — sempre sincronizados); pagamento/contato vêm dos itens INFO. Serviços
 * NÃO estão aqui: o catálogo central vive em /painel/agenda/servicos
 * (lib/agenda/services.ts) — o formulário só alimenta INFOS e horários. */
export async function getCompanyInfo(tenantId: string): Promise<CompanyInfoInput> {
  const [tenant, config, infoItems] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { workingHours: true } }),
    prisma.companyConfig.findUnique({
      where: { tenantId },
      select: { description: true, address: true },
    }),
    prisma.agentKnowledgeItem.findMany({
      where: {
        tenantId,
        kind: 'INFO',
        title: { in: [COMPANY_INFO_TITLES.paymentMethods, COMPANY_INFO_TITLES.contact] },
      },
      select: { title: true, content: true },
    }),
  ]);

  const contentByTitle = new Map(infoItems.map((item) => [item.title, item.content]));

  return {
    about: config?.description ?? '',
    address: config?.address ?? '',
    paymentMethods: contentByTitle.get(COMPANY_INFO_TITLES.paymentMethods) ?? '',
    contact: contentByTitle.get(COMPANY_INFO_TITLES.contact) ?? '',
    workingHours: tenant?.workingHours ?? '',
  };
}

/**
 * Grava os dados da empresa em UMA transação:
 * - 'Sobre a empresa'/'Endereço' → CompanyConfig.description/address via
 *   upsertCompanyIdentityPartial (edição degrada a revisão para
 *   INCOMPLETE; vazio limpa o campo — nunca desativa itens INFO);
 * - pagamento/contato → INFO por título (findFirst + update/create; campo
 *   vazio → active false — nunca apaga o item de outras origens);
 * - horários direto no Tenant (tool get_working_hours).
 * Serviços ficaram FORA deste fluxo (Fase 12): o replace completo
 * destruiria vínculos de profissional e o histórico de agendamentos —
 * o catálogo central (lib/agenda/services.ts) é a fonte da verdade.
 */
export async function saveCompanyInfo(
  tenantId: string,
  input: CompanyInfoInput,
  userId: string | null = null,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await upsertCompanyIdentityPartial(
      tenantId,
      userId,
      {
        description: input.about.trim() || null,
        address: input.address.trim() || null,
      },
      tx,
    );

    for (const [field, title] of [
      ['paymentMethods', COMPANY_INFO_TITLES.paymentMethods],
      ['contact', COMPANY_INFO_TITLES.contact],
    ] as const) {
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
  });
}
