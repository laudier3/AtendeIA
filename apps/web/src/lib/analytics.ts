import 'server-only';

import { cache } from 'react';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';

import { getCurrentUser, type SessionUser } from '@/lib/auth';
import { RESPONSE_WINDOW_DAYS, bucketByDay, growthPercent, startOfDay } from '@/lib/analytics-core';

/**
 * Camada de dados do painel (Fase 4). TODA query é obrigatoriamente
 * escopada pelo `tenantId` vindo da sessão validada — nunca de parâmetros
 * de URL ou de dados do client (spec: nunca confiar no frontend para
 * autorização). `cache()` do React memoiza por requisição (RSC).
 */

/** Redireciona para o login quando não há sessão válida. */
export async function requireTenantSession(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');
  return user;
}

/** Papéis que podem editar configurações da empresa. */
export function canManageTenant(role: SessionUser['tenant']['role']): boolean {
  return role === 'OWNER' || role === 'ADMIN' || role === 'MANAGER';
}

export type Kpi = { current: number; previous: number; growth: number | null };

export type DashboardStats = {
  conversations: Kpi;
  leads: Kpi;
  sales: Kpi;
  revenue: Kpi;
};

/** KPIs do topo: total no período e crescimento vs. período anterior. */
export const getDashboardStats = cache(async (tenantId: string): Promise<DashboardStats> => {
  const now = new Date();
  const window = 30; // comparativo 30d vs 30d anteriores
  const currentStart = startOfDay(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - window),
  );
  const previousStart = startOfDay(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2 * window),
  );

  const currentRange = { gte: currentStart };
  const previousRange = { gte: previousStart, lt: currentStart };

  const [
    conversations,
    conversationsPrevious,
    leads,
    leadsPrevious,
    sales,
    salesPrevious,
    revenue,
    revenuePrevious,
  ] = await Promise.all([
    prisma.conversation.count({ where: { tenantId, deletedAt: null, createdAt: currentRange } }),
    prisma.conversation.count({ where: { tenantId, deletedAt: null, createdAt: previousRange } }),
    prisma.contact.count({ where: { tenantId, type: 'LEAD', createdAt: currentRange } }),
    prisma.contact.count({ where: { tenantId, type: 'LEAD', createdAt: previousRange } }),
    prisma.payment.count({
      where: { tenantId, status: 'PAID', paidAt: currentRange },
    }),
    prisma.payment.count({
      where: { tenantId, status: 'PAID', paidAt: previousRange },
    }),
    prisma.payment.aggregate({
      where: { tenantId, status: 'PAID', paidAt: currentRange },
      _sum: { amountCents: true },
    }),
    prisma.payment.aggregate({
      where: { tenantId, status: 'PAID', paidAt: previousRange },
      _sum: { amountCents: true },
    }),
  ]);

  const revenueCurrent = revenue._sum.amountCents ?? 0;
  const revenuePrev = revenuePrevious._sum.amountCents ?? 0;

  return {
    conversations: {
      current: conversations,
      previous: conversationsPrevious,
      growth: growthPercent(conversations, conversationsPrevious),
    },
    leads: { current: leads, previous: leadsPrevious, growth: growthPercent(leads, leadsPrevious) },
    sales: { current: sales, previous: salesPrevious, growth: growthPercent(sales, salesPrevious) },
    revenue: {
      current: revenueCurrent,
      previous: revenuePrev,
      growth: growthPercent(revenueCurrent, revenuePrev),
    },
  };
});

/** Conversas criadas por dia no período (dias sem conversa = zero). */
export const getConversationsPerDay = cache(async (tenantId: string, days: number) => {
  const now = new Date();
  const since = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
  const conversations = await prisma.conversation.findMany({
    where: { tenantId, deletedAt: null, createdAt: { gte: since } },
    select: { createdAt: true },
  });
  return bucketByDay(conversations, days, now);
});

export type Indicators = {
  /** Taxa de resposta: conversas com inbound respondidas (últimos 30d). */
  responseRate: { answered: number; total: number; percent: number | null };
  /** Tempo médio entre mensagem do cliente e resposta da IA (min). */
  avgResponseMinutes: number | null;
  /** Satisfação média (1–5) e nº de avaliações. */
  satisfaction: { avg: number | null; count: number };
  /** Crescimento de conversas: 30d vs 30d anteriores. */
  monthlyGrowth: number | null;
};

export const getIndicators = cache(async (tenantId: string): Promise<Indicators> => {
  const now = new Date();
  const windowDays = RESPONSE_WINDOW_DAYS;
  const since = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - windowDays));

  const [messages, satisfaction, currentCount, previousCount] = await Promise.all([
    prisma.message.findMany({
      where: { conversation: { tenantId, deletedAt: null }, createdAt: { gte: since } },
      select: { conversationId: true, direction: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.conversation.aggregate({
      where: { tenantId, deletedAt: null, rating: { not: null } },
      _avg: { rating: true },
      _count: { rating: true },
    }),
    prisma.conversation.count({
      where: { tenantId, deletedAt: null, createdAt: { gte: since } },
    }),
    prisma.conversation.count({
      where: { tenantId, deletedAt: null, createdAt: isWithinPreviousDaysRange(now, windowDays) },
    }),
  ]);

  // Agrupa mensagens por conversa e calcula resposta/tempo em memória
  // (Postgres não tem "próximo registro" simples; volumes por tenant são
  // limitados pela janela de 30 dias).
  type ConvBuckets = { inbounds: Date[]; outbounds: Date[] };
  const byConversation = new Map<string, ConvBuckets>();
  for (const message of messages) {
    let entry = byConversation.get(message.conversationId);
    if (!entry) {
      entry = { inbounds: [], outbounds: [] };
      byConversation.set(message.conversationId, entry);
    }
    if (message.direction === 'INBOUND') entry.inbounds.push(message.createdAt);
    else entry.outbounds.push(message.createdAt);
  }

  let answered = 0;
  let totalWithInbound = 0;
  const responseDeltasMinutes: number[] = [];
  for (const { inbounds, outbounds } of byConversation.values()) {
    if (inbounds.length === 0) continue;
    totalWithInbound += 1;
    // Guard acima garante pelo menos 1 elemento em cada acesso.
    const lastInbound = inbounds[inbounds.length - 1]!;
    const lastOutbound = outbounds[outbounds.length - 1];
    if (lastOutbound !== undefined && lastOutbound > lastInbound) answered += 1;

    // Tempo médio: primeira resposta posterior a cada inbound (ponteiro
    // linear — listas curtas e ordenadas).
    let outboundIndex = 0;
    for (const inbound of inbounds) {
      while (outboundIndex < outbounds.length && outbounds[outboundIndex]! <= inbound) {
        outboundIndex += 1;
      }
      const nextOutbound = outbounds[outboundIndex];
      if (nextOutbound === undefined) break;
      responseDeltasMinutes.push((nextOutbound.getTime() - inbound.getTime()) / 60000);
    }
  }

  const avgResponseMinutes =
    responseDeltasMinutes.length > 0
      ? responseDeltasMinutes.reduce((sum, value) => sum + value, 0) / responseDeltasMinutes.length
      : null;

  return {
    responseRate: {
      answered,
      total: totalWithInbound,
      percent: totalWithInbound > 0 ? (answered / totalWithInbound) * 100 : null,
    },
    avgResponseMinutes,
    satisfaction: {
      avg: satisfaction._avg.rating ?? null,
      count: satisfaction._count.rating,
    },
    monthlyGrowth: previousCount > 0 ? growthPercent(currentCount, previousCount) : null,
  };
});

function isWithinPreviousDaysRange(now: Date, days: number) {
  const start = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2 * days));
  const end = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
  return { gte: start, lt: end };
}

export type RecentConversation = {
  id: string;
  contactName: string;
  contactType: 'LEAD' | 'CLIENT';
  status: 'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE';
  rating: number | null;
  lastMessagePreview: string | null;
  lastMessageAt: Date;
};

export const getRecentConversations = cache(
  async (tenantId: string, limit = 6): Promise<RecentConversation[]> => {
    const conversations = await prisma.conversation.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { lastMessageAt: 'desc' },
      take: limit,
      select: {
        id: true,
        status: true,
        rating: true,
        lastMessagePreview: true,
        lastMessageAt: true,
        contact: { select: { name: true, type: true } },
      },
    });
    return conversations.map((conversation) => ({
      ...conversation,
      contactName: conversation.contact.name,
      contactType: conversation.contact.type,
    }));
  },
);

export type UnreadNotification = {
  id: string;
  lastMessageAt: Date;
  lastMessagePreview: string | null;
  contactName: string;
};

/** Conversas que pedem atenção humana (feed de notificações do header):
 * não lidas + aguardando atendente (Fase 6 — a IA pausa e o sino toca) +
 * atendimento humano em curso (HUMAN_ACTIVE — a IA está bloqueada 60 min). */
export const getUnreadConversations = cache(
  async (tenantId: string, limit = 10): Promise<UnreadNotification[]> => {
    const conversations = await prisma.conversation.findMany({
      where: {
        tenantId,
        deletedAt: null,
        status: { in: ['UNREAD', 'AWAITING_HUMAN', 'HUMAN_ACTIVE'] },
      },
      orderBy: { lastMessageAt: 'desc' },
      take: limit,
      select: {
        id: true,
        lastMessageAt: true,
        lastMessagePreview: true,
        contact: { select: { name: true } },
      },
    });
    return conversations.map((conversation) => ({
      ...conversation,
      contactName: conversation.contact.name,
    }));
  },
);

/** Total de conversas que pedem atenção (badge do sino): não lidas +
 * aguardando humano + atendimento humano em curso. */
export const getUnreadCount = cache(async (tenantId: string): Promise<number> =>
  prisma.conversation.count({
    where: {
      tenantId,
      deletedAt: null,
      status: { in: ['UNREAD', 'AWAITING_HUMAN', 'HUMAN_ACTIVE'] },
    },
  }),
);

/**
 * Filtro de status da lista. `HUMAN` é um pseudo-filtro que cobre os DOIS
 * estados de atendimento humano (aguardando + em curso); AWAITING_HUMAN
 * segue aceito por compatibilidade com URLs/filtros antigos.
 */
export type ConversationStatusFilter =
  'ALL' | 'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE' | 'HUMAN';

export const VALID_STATUS_FILTERS: readonly ConversationStatusFilter[] = [
  'ALL',
  'OPEN',
  'UNREAD',
  'RESOLVED',
  'AWAITING_HUMAN',
  'HUMAN_ACTIVE',
  'HUMAN',
];

export type ConversationListItem = {
  id: string;
  contactName: string;
  contactType: 'LEAD' | 'CLIENT';
  status: 'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE';
  lastMessagePreview: string | null;
  lastMessageAt: Date;
};

/** Busca de conversas (nome/telefone/prévia) com filtro de status. */
export const searchConversations = cache(
  async (
    tenantId: string,
    query: string,
    status: ConversationStatusFilter,
    limit = 20,
  ): Promise<ConversationListItem[]> => {
    const trimmed = query.trim().slice(0, 100);
    const where: Record<string, unknown> = { tenantId, deletedAt: null };
    // Pseudo-filtro HUMAN: os dois estados de atendimento humano juntos.
    if (status === 'HUMAN') where.status = { in: ['AWAITING_HUMAN', 'HUMAN_ACTIVE'] };
    else if (status !== 'ALL') where.status = status;
    if (trimmed.length > 0) {
      where.OR = [
        { contact: { name: { contains: trimmed, mode: 'insensitive' } } },
        { contact: { phone: { contains: trimmed, mode: 'insensitive' } } },
        { lastMessagePreview: { contains: trimmed, mode: 'insensitive' } },
      ];
    }
    const conversations = await prisma.conversation.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      take: limit,
      select: {
        id: true,
        status: true,
        lastMessagePreview: true,
        lastMessageAt: true,
        contact: { select: { name: true, type: true } },
      },
    });
    return conversations.map((conversation) => ({
      ...conversation,
      contactName: conversation.contact.name,
      contactType: conversation.contact.type,
    }));
  },
);

export type ContactListItem = {
  id: string;
  name: string;
  phone: string | null;
  type: 'LEAD' | 'CLIENT';
  createdAt: Date;
  conversationCount: number;
  lastStatus: 'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE' | null;
  lastMessageAt: Date | null;
};

export const getContacts = cache(
  async (tenantId: string, type: 'ALL' | 'LEAD' | 'CLIENT'): Promise<ContactListItem[]> => {
    // Compat: devolve os itens (sem paginação). A página de leads usa
    // getContactsPage (lib/contacts) — lista paginada com busca.
    const { getContactsPage } = await import('@/lib/contacts');
    const page = await getContactsPage(tenantId, { type, q: '', page: 1, pageSize: 50 });
    return page.items;
  },
);

export type ConversationDetail = {
  id: string;
  status: 'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE';
  rating: number | null;
  createdAt: Date;
  contact: { name: string; phone: string | null; type: 'LEAD' | 'CLIENT' };
  messages: Array<ConversationMessageData>;
};

/** Mensagem da conversa com o status de entrega (ticks do painel). */
export type ConversationMessageData = {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  body: string;
  createdAt: Date;
  editedAt: Date | null;
  deletedAt: Date | null;
  deliveryStatus: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | null;
  deliveredAt: Date | null;
  readAt: Date | null;
  /** Tipo declarado pela Meta (audio, image...) — null = texto/sem tipo. */
  messageType: string | null;
  /** URL do mídia resolvida (expira na Meta). */
  mediaUrl: string | null;
};

const MESSAGE_STATUS_SELECT = {
  id: true,
  direction: true,
  body: true,
  createdAt: true,
  editedAt: true,
  deletedAt: true,
  deliveryStatus: true,
  deliveredAt: true,
  readAt: true,
  messageType: true,
  mediaUrl: true,
} as const;

/** Detalhe de uma conversa — SEMPRE filtrado por tenant (isolamento). */
export const getConversationDetail = cache(
  async (tenantId: string, conversationId: string): Promise<ConversationDetail | null> => {
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversationId, tenantId, deletedAt: null },
      select: {
        id: true,
        status: true,
        rating: true,
        createdAt: true,
        contact: { select: { name: true, phone: true, type: true } },
        messages: {
          orderBy: { createdAt: 'asc' },
          select: MESSAGE_STATUS_SELECT,
        },
      },
    });
    if (!conversation) return null;
    return {
      ...conversation,
      contact: {
        name: conversation.contact.name,
        phone: conversation.contact.phone,
        type: conversation.contact.type,
      },
    };
  },
);

/**
 * Mensagens de uma conversa para o POLLING do painel (3s). SEM `cache()`:
 * a memoização RSC não pode governar frescor de uma rota live — cada
 * chamada lê o banco. Retorna null para conversa inexistente, de outro
 * tenant OU deletada (o client usa o 404 para parar o poll).
 */
export async function getConversationMessagesWithStatus(
  tenantId: string,
  conversationId: string,
): Promise<ConversationMessageData[] | null> {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, tenantId, deletedAt: null },
    select: { id: true },
  });
  if (!conversation) return null;
  return prisma.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'asc' },
    select: MESSAGE_STATUS_SELECT,
  });
}

export type ReportsData = {
  totals: {
    conversations: number;
    messagesInbound: number;
    messagesOutbound: number;
    clients: number;
    revenueCents: number;
    satisfactionAvg: number | null;
    satisfactionCount: number;
    avgResponseMinutes: number | null;
  };
  /** Últimas 12 semanas de conversas (para o gráfico de relatório). */
  weeks: Array<{ key: string; label: string; conversations: number }>;
  topContacts: Array<{ name: string; conversations: number }>;
};

export const getReportsData = cache(async (tenantId: string): Promise<ReportsData> => {
  const now = new Date();
  const weeksStart = startOfDay(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - 12 * 7),
  );

  const [conversations, messages, clients, revenue, satisfaction, indicators] = await Promise.all([
    prisma.conversation.findMany({
      where: { tenantId, deletedAt: null, createdAt: { gte: weeksStart } },
      select: { createdAt: true },
    }),
    prisma.message.findMany({
      where: { conversation: { tenantId, deletedAt: null }, createdAt: { gte: weeksStart } },
      select: { direction: true },
    }),
    prisma.contact.count({ where: { tenantId, type: 'CLIENT' } }),
    prisma.payment.aggregate({
      where: { tenantId, status: 'PAID' },
      _sum: { amountCents: true },
    }),
    prisma.conversation.aggregate({
      where: { tenantId, deletedAt: null, rating: { not: null } },
      _avg: { rating: true },
      _count: { rating: true },
    }),
    getIndicators(tenantId),
  ]);

  // Baldes semanais (12 semanas, seg-fechado), preenchendo zeros.
  const weeks: ReportsData['weeks'] = [];
  const weekCounts = new Map<string, number>();
  const monday = (date: Date): Date => {
    const day = date.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    return startOfDay(new Date(date.getFullYear(), date.getMonth(), date.getDate() + diff));
  };
  const thisMonday = monday(now);
  for (let i = 11; i >= 0; i--) {
    const weekStart = new Date(
      thisMonday.getFullYear(),
      thisMonday.getMonth(),
      thisMonday.getDate() - 7 * i,
    );
    const key = weekStart.toISOString();
    weekCounts.set(key, 0);
    weeks.push({
      key,
      label: new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(
        weekStart,
      ),
      conversations: 0,
    });
  }
  for (const conversation of conversations) {
    const key = monday(conversation.createdAt).toISOString();
    const current = weekCounts.get(key);
    if (current !== undefined) weekCounts.set(key, current + 1);
  }
  for (const week of weeks) {
    week.conversations = weekCounts.get(week.key) ?? 0;
  }

  // Contatos mais ativos: por nº de conversas (agregação em memória).
  const topContactCounts = await prisma.contact.findMany({
    where: { tenantId },
    select: { name: true, _count: { select: { conversations: { where: { deletedAt: null } } } } },
    orderBy: { conversations: { _count: 'desc' } },
    take: 5,
  });

  let messagesInbound = 0;
  let messagesOutbound = 0;
  for (const message of messages) {
    if (message.direction === 'INBOUND') messagesInbound += 1;
    else messagesOutbound += 1;
  }

  return {
    totals: {
      conversations: conversations.length,
      messagesInbound,
      messagesOutbound,
      clients,
      revenueCents: revenue._sum.amountCents ?? 0,
      satisfactionAvg: satisfaction._avg.rating ?? null,
      satisfactionCount: satisfaction._count.rating,
      avgResponseMinutes: indicators.avgResponseMinutes,
    },
    weeks,
    topContacts: topContactCounts.map((contact) => ({
      name: contact.name,
      conversations: contact._count.conversations,
    })),
  };
});

export const getTenantSettings = cache(async (tenantId: string) =>
  prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { name: true, slug: true, whatsappNumber: true, createdAt: true },
  }),
);

export type IntegrationStatus = {
  key: 'whatsapp' | 'evolution' | 'deepseek' | 'stripe' | 'resend';
  name: string;
  description: string;
  configured: boolean;
  envNames: string[];
};

/**
 * Estado real das integrações a partir do ambiente do servidor.
 * Sem credencial → "não configurado" (spec §40: nunca fingir sucesso).
 */
export function getIntegrationsStatus(): IntegrationStatus[] {
  const env = process.env;
  return [
    {
      key: 'whatsapp',
      name: 'WhatsApp Business API',
      description:
        'Recebe mensagens do WhatsApp e responde com a IA. Necessário para o atendimento funcionar.',
      configured: Boolean(env.WHATSAPP_ACCESS_TOKEN),
      envNames: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_APP_SECRET'],
    },
    {
      key: 'evolution',
      name: 'Evolution API (WhatsApp via QR)',
      description:
        'Canal alternativo de WhatsApp via QR Code (WhatsApp Web). Exige URL e apikey global do servidor Evolution.',
      configured: Boolean(env.EVOLUTION_API_URL && env.EVOLUTION_API_KEY),
      envNames: ['EVOLUTION_API_URL', 'EVOLUTION_API_KEY'],
    },
    {
      key: 'deepseek',
      name: 'DeepSeek',
      description: 'Modelo de linguagem que gera as respostas automáticas da IA de atendimento.',
      configured: Boolean(env.DEEPSEEK_API_KEY),
      envNames: ['DEEPSEEK_API_KEY'],
    },
    {
      key: 'stripe',
      name: 'Stripe',
      description: 'Cobrança recorrente de planos e pagamentos de vendas dentro do painel.',
      configured: Boolean(env.STRIPE_SECRET_KEY),
      envNames: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
    },
    {
      key: 'resend',
      name: 'Resend (e-mail)',
      description:
        'E-mails transacionais (boas-vindas, recuperação de senha, avisos de pagamento) e campanhas de marketing.',
      configured: Boolean(env.RESEND_API_KEY && env.RESEND_FROM),
      envNames: ['RESEND_API_KEY', 'RESEND_FROM'],
    },
  ];
}
