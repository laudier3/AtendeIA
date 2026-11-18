// ─── Base de conhecimento comercial (Marketing Autônomo) ───────────
// Agregador READ-ONLY dos dados confirmados do tenant: empresa, catálogo,
// público e resultados de campanhas. É TUDO o que o planejador pode usar
// — a IA nunca inventa preço/desconto/condição; sem dado, não há dado.
// Worker-safe (sem server-only/next/*).

import { prisma } from '@smartatende/database';

export type MarketingKnowledge = {
  company: {
    name: string;
    segment: string | null;
    description: string | null;
  };
  services: Array<{
    id: string;
    name: string;
    kind: string;
    category: string | null;
    priceCents: number | null;
  }>;
  audience: {
    totalContacts: number;
    hot: number;
    warm: number;
    cold: number;
    recoverable: number;
    inactive: number;
    clients: number;
    contactsWithMessages: number;
  };
  recentCampaigns: Array<{
    id: string;
    channel: string;
    status: string;
    sentAt: Date | null;
    sentCount: number;
    failedCount: number;
    optedOutCount: number;
  }>;
};

/** true quando o tenant tem o mínimo para o planejador trabalhar. */
export async function hasMarketingKnowledge(tenantId: string): Promise<boolean> {
  const [services, contactsWithMessages] = await Promise.all([
    prisma.service.count({ where: { tenantId, active: true } }),
    prisma.conversation.count({
      where: { tenantId, deletedAt: null, messages: { some: {} } },
    }),
  ]);
  return services > 0 && contactsWithMessages > 0;
}

/**
 * Conhecimento comercial do tenant (dados confirmados, nunca fabricados).
 * null = tenant inexistente.
 */
export async function getMarketingKnowledge(tenantId: string): Promise<MarketingKnowledge | null> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: {
      id: true,
      name: true,
      companyConfig: { select: { segment: true, description: true } },
    },
  });
  if (!tenant) return null;

  const [
    services,
    totalContacts,
    hot,
    warm,
    cold,
    recoverable,
    inactive,
    clients,
    conversations,
    recentCampaigns,
  ] = await Promise.all([
    prisma.service.findMany({
      where: { tenantId, active: true },
      orderBy: { sortOrder: 'asc' },
      take: 20,
      select: { id: true, name: true, kind: true, category: true, priceCents: true },
    }),
    prisma.contact.count({ where: { tenantId } }),
    prisma.contact.count({ where: { tenantId, temperature: 'HOT' } }),
    prisma.contact.count({ where: { tenantId, temperature: 'WARM' } }),
    prisma.contact.count({ where: { tenantId, temperature: 'COLD' } }),
    prisma.contact.count({ where: { tenantId, commercialStage: 'RECOVERABLE' } }),
    prisma.contact.count({ where: { tenantId, commercialStage: 'INACTIVE' } }),
    prisma.contact.count({ where: { tenantId, type: 'CLIENT' } }),
    prisma.conversation.count({ where: { tenantId, deletedAt: null, messages: { some: {} } } }),
    prisma.campaign.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: {
        id: true,
        channel: true,
        status: true,
        sentAt: true,
        _count: {
          select: {
            recipients: {
              where: { OR: [{ status: 'SENT' }, { status: 'FAILED' }, { status: 'OPTED_OUT' }] },
            },
          },
        },
        recipients: {
          where: { status: { in: ['SENT', 'FAILED', 'OPTED_OUT'] } },
          select: { status: true },
        },
      },
    }),
  ]);

  return {
    company: {
      name: tenant.name,
      segment: tenant.companyConfig?.segment ?? null,
      description: tenant.companyConfig?.description ?? null,
    },
    services,
    audience: {
      totalContacts,
      hot,
      warm,
      cold,
      recoverable,
      inactive,
      clients,
      contactsWithMessages: conversations,
    },
    recentCampaigns: recentCampaigns.map((campaign) => ({
      id: campaign.id,
      channel: campaign.channel,
      status: campaign.status,
      sentAt: campaign.sentAt,
      sentCount: campaign.recipients.filter((recipient) => recipient.status === 'SENT').length,
      failedCount: campaign.recipients.filter((recipient) => recipient.status === 'FAILED').length,
      optedOutCount: campaign.recipients.filter((recipient) => recipient.status === 'OPTED_OUT')
        .length,
    })),
  };
}

/** JSON compacto do conhecimento para o prompt do planejador. */
export function knowledgeToPromptJson(knowledge: MarketingKnowledge): string {
  return JSON.stringify({
    empresa: {
      nome: knowledge.company.name,
      segmento: knowledge.company.segment,
      descricao: knowledge.company.description?.slice(0, 400),
    },
    servicos: knowledge.services.map((service) => ({
      id: service.id,
      nome: service.name,
      tipo: service.kind,
      categoria: service.category,
      precoCentavos: service.priceCents,
    })),
    publico: knowledge.audience,
    campanhasRecentes: knowledge.recentCampaigns.map((campaign) => ({
      canal: campaign.channel,
      status: campaign.status,
      enviadas: campaign.sentCount,
      falhas: campaign.failedCount,
      descadastros: campaign.optedOutCount,
    })),
  });
}
