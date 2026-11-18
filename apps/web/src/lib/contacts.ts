// ─── CRM de contatos (Fase 9) ─────────────────────────────────────
// Camada de leitura/geração/exportação dos contatos do tenant. O model
// Contact já é alimentado pelo webhook do WhatsApp (upsertContactByPhone);
// aqui entram o detalhe, o perfil gerado por IA a partir das conversas e
// a exportação CSV. Sempre escopado por tenant (anti-IDOR).

import 'server-only';

import { cache } from 'react';
import { prisma } from '@smartatende/database';

import { getAiProvider } from '@/lib/ai/provider';
import { escapeCsvCell } from '@/lib/contacts-csv';
import { enforceFixedWindowRateLimit } from '@/lib/rate-limit-service';

/** Tipo de contato (espelho do enum Prisma — unions locais, padrão do projeto). */
export type ContactTypeKey = 'LEAD' | 'CLIENT';
export type ContactSourceKey = 'WHATSAPP' | 'MANUAL' | 'IMPORT';

/**
 * Perfil de cliente gerado por IA. Shape tolerante: conteúdo originado de
 * LLM — qualquer campo pode faltar; o parser é defensivo.
 */
export type ContactProfile = {
  summary: string;
  interests: string[];
  intent: string;
  generatedAt: string;
};

/** Parser defensivo do perfil: qualquer shape estranho vira vazio. */
export function parseContactProfile(raw: unknown): ContactProfile | null {
  if (raw === null || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const summary = typeof value.summary === 'string' ? value.summary : '';
  const intent = typeof value.intent === 'string' ? value.intent : '';
  const interests = Array.isArray(value.interests)
    ? value.interests.filter((item): item is string => typeof item === 'string').slice(0, 10)
    : [];
  if (!summary && !intent && interests.length === 0) return null;
  return {
    summary,
    intent,
    interests,
    generatedAt: typeof value.generatedAt === 'string' ? value.generatedAt : '',
  };
}

/**
 * Normaliza telefone para o formato do banco (SÓ dígitos, como o webhook
 * guarda: 55 + DDD + número). Entrada livre ("(11) 99999-8888",
 * "+55 11 99999-8888"); 10-11 dígitos são BR → ganham o DDI 55. Fora
 * disso devolve os dígitos crus (best-effort para import).
 */
export function normalizeContactPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  return digits;
}

export type ContactListItem = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  type: ContactTypeKey;
  source: ContactSourceKey;
  commercialStage: ContactStageKey;
  temperature: TemperatureKey | null;
  conversionScore: number | null;
  createdAt: Date;
  conversationCount: number;
  lastStatus: 'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE' | null;
  lastMessageAt: Date | null;
};

export type ContactPage = {
  items: ContactListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

/** Etapas/temperaturas do funil comercial (filtros da lista). */
export type ContactStageKey =
  | 'NEW'
  | 'QUALIFYING'
  | 'INTERESTED'
  | 'NEGOTIATING'
  | 'CLIENT'
  | 'INACTIVE'
  | 'RECOVERABLE'
  | 'LOST';
export type TemperatureKey = 'HOT' | 'WARM' | 'COLD';

export type ContactListFilters = {
  type: 'ALL' | ContactTypeKey;
  q: string;
  page: number;
  pageSize: number;
  /** Filtro por etapa comercial (allowlist no caller). */
  stage?: ContactStageKey;
  /** Filtro por temperatura comercial. */
  temperature?: TemperatureKey;
  /** Filtro por origem do contato. */
  source?: ContactSourceKey;
  /** Ordenação: createdAt (padrão) ou última atividade. */
  order?: 'created' | 'activity';
};

export type ContactDetail = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  type: ContactTypeKey;
  source: ContactSourceKey;
  commercialStage: ContactStageKey;
  temperature: TemperatureKey | null;
  conversionScore: number | null;
  notes: string | null;
  profile: ContactProfile | null;
  createdAt: Date;
  conversations: Array<{
    id: string;
    status: 'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE';
    lastMessageAt: Date | null;
  }>;
};

/** Lista paginada de contatos (substitui a lista antiga limitada a 50). */
export const getContactsPage = cache(
  async (tenantId: string, input: ContactListFilters): Promise<ContactPage> => {
    const where: Record<string, unknown> = { tenantId };
    if (input.type !== 'ALL') where.type = input.type;
    if (input.stage) where.commercialStage = input.stage;
    if (input.temperature) where.temperature = input.temperature;
    if (input.source) where.source = input.source;
    const query = input.q.trim().slice(0, 100);
    if (query.length > 0) {
      where.OR = [
        { name: { contains: query, mode: 'insensitive' } },
        { phone: { contains: query } },
        { email: { contains: query, mode: 'insensitive' } },
      ];
    }

    const skip = (input.page - 1) * input.pageSize;
    const select = {
      id: true,
      name: true,
      phone: true,
      email: true,
      type: true,
      source: true,
      commercialStage: true,
      temperature: true,
      conversionScore: true,
      createdAt: true,
      _count: { select: { conversations: { where: { deletedAt: null } } } },
      conversations: {
        where: { deletedAt: null },
        orderBy: { lastMessageAt: 'desc' },
        take: 1,
        select: { status: true, lastMessageAt: true },
      },
    } as const;

    let total: number;
    let rows: Array<{
      id: string;
      name: string;
      phone: string | null;
      email: string | null;
      type: ContactTypeKey;
      source: ContactSourceKey;
      commercialStage: ContactStageKey;
      temperature: TemperatureKey | null;
      conversionScore: number | null;
      createdAt: Date;
      _count: { conversations: number };
      conversations: Array<{
        status: 'OPEN' | 'UNREAD' | 'RESOLVED' | 'AWAITING_HUMAN' | 'HUMAN_ACTIVE';
        lastMessageAt: Date | null;
      }>;
    }>;

    if (input.order === 'activity') {
      // Ordenação por última atividade: groupBy sobre as conversas do
      // tenant + ordenação em memória (Prisma não ordena por relação).
      const [count, matching, groups] = await Promise.all([
        prisma.contact.count({ where }),
        prisma.contact.findMany({ where, select: { id: true, createdAt: true } }),
        prisma.conversation.groupBy({
          by: ['contactId'],
          where: { tenantId, deletedAt: null },
          _max: { lastMessageAt: true },
        }),
      ]);
      total = count;
      const activityByContact = new Map<string, number>();
      for (const group of groups) {
        if (group.contactId && group._max.lastMessageAt) {
          activityByContact.set(group.contactId, group._max.lastMessageAt.getTime());
        }
      }
      matching.sort(
        (a, b) =>
          (activityByContact.get(b.id) ?? 0) - (activityByContact.get(a.id) ?? 0) ||
          b.createdAt.getTime() - a.createdAt.getTime(),
      );
      const pageIds = matching.slice(skip, skip + input.pageSize).map((contact) => contact.id);
      const fetched = await prisma.contact.findMany({
        where: { id: { in: pageIds } },
        select,
      });
      const byId = new Map(fetched.map((contact) => [contact.id, contact]));
      rows = pageIds
        .map((id) => byId.get(id))
        .filter((contact): contact is NonNullable<typeof contact> => contact !== undefined);
    } else {
      const [count, contacts] = await Promise.all([
        prisma.contact.count({ where }),
        prisma.contact.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: input.pageSize,
          select,
        }),
      ]);
      total = count;
      rows = contacts;
    }

    return {
      items: rows.map((contact) => ({
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
        type: contact.type,
        source: contact.source,
        commercialStage: contact.commercialStage,
        temperature: contact.temperature,
        conversionScore: contact.conversionScore,
        createdAt: contact.createdAt,
        conversationCount: contact._count.conversations,
        lastStatus: contact.conversations[0]?.status ?? null,
        lastMessageAt: contact.conversations[0]?.lastMessageAt ?? null,
      })),
      total,
      page: input.page,
      pageSize: input.pageSize,
      totalPages: Math.max(1, Math.ceil(total / input.pageSize)),
    };
  },
);

/**
 * Busca rápida de contatos para o seletor de cliente (ex.: formulário de
 * agendamento). Nome ou telefone, máximo 10 — o próprio form pode criar
 * um contato novo. Escopado por tenant (anti-IDOR).
 */
export async function searchContacts(
  tenantId: string,
  query: string,
  limit = 10,
): Promise<Array<{ id: string; name: string; phone: string | null }>> {
  const q = query.trim().slice(0, 100);
  const where: Record<string, unknown> = { tenantId };
  if (q.length > 0) {
    where.OR = [{ name: { contains: q, mode: 'insensitive' } }, { phone: { contains: q } }];
  }
  return prisma.contact.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 20),
    select: { id: true, name: true, phone: true },
  });
}

/** Detalhe do contato — SEMPRE filtrado por tenant (isolamento). */
export const getContactForTenant = cache(
  async (tenantId: string, contactId: string): Promise<ContactDetail | null> => {
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, tenantId },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        type: true,
        source: true,
        commercialStage: true,
        temperature: true,
        conversionScore: true,
        notes: true,
        profile: true,
        createdAt: true,
        conversations: {
          where: { deletedAt: null },
          orderBy: { lastMessageAt: 'desc' },
          take: 10,
          select: { id: true, status: true, lastMessageAt: true },
        },
      },
    });
    if (!contact) return null;
    return { ...contact, profile: parseContactProfile(contact.profile) };
  },
);

const PROFILE_PROMPT = `Você resume o perfil de um cliente de uma empresa brasileira a partir das mensagens que ELE enviou no WhatsApp.
Responda APENAS com JSON válido, sem markdown, neste formato:
{"summary":"2-3 frases sobre quem é e o que busca","interests":["interesse 1","interesse 2"],"intent":"intenção principal da conversa"}
Regras: fale sobre o cliente em terceira pessoa; interesses no máximo 5 itens curtos; se não houver informação suficiente, use textos curtos e honestos ("sem informação suficiente").`;

/**
 * Gera o perfil do contato com IA a partir das últimas mensagens que ELE
 * enviou. Chamada direta ao provider (sem tools/handoff — não é o agente
 * do atendimento). Rate limit por contato protege o custo de LLM.
 */
export async function generateContactProfile(
  tenantId: string,
  contactId: string,
): Promise<ContactProfile> {
  await enforceFixedWindowRateLimit(`contact-profile:${tenantId}:${contactId}`, 3, 15 * 60);

  const contact = await prisma.contact.findFirst({
    where: { id: contactId, tenantId },
    select: {
      id: true,
      conversations: {
        where: { deletedAt: null },
        select: {
          messages: {
            where: { direction: 'INBOUND', deletedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 40,
            select: { body: true },
          },
        },
      },
    },
  });
  if (!contact) throw new Error('Contato não encontrado.');

  const transcript = contact.conversations
    .flatMap((conversation) => conversation.messages.map((message) => message.body))
    .slice(0, 40)
    .reverse()
    .join('\n')
    .slice(-8000);
  if (transcript.trim().length === 0) {
    throw new Error(
      'Este contato ainda não enviou mensagens. Perfil só pode ser gerado após a conversa.',
    );
  }

  const provider = await getAiProvider();
  const response = await provider.chatCompletion({
    messages: [
      { role: 'system', content: PROFILE_PROMPT },
      { role: 'user', content: transcript },
    ],
    temperature: 0.4,
    maxTokens: 600,
    timeoutMs: 20_000,
  });

  // Parse defensivo: LLM pode devolver markdown/erros — nunca confiar.
  const raw = response.content
    .trim()
    .replace(/^```json\s*/, '')
    .replace(/```$/, '')
    .trim();
  let parsed: Record<string, unknown> | null = null;
  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    if (json !== null && typeof json === 'object') parsed = json;
  } catch {
    parsed = null;
  }

  const profile: ContactProfile = {
    summary: typeof parsed?.summary === 'string' ? parsed.summary : raw.slice(0, 1000),
    interests: Array.isArray(parsed?.interests)
      ? parsed.interests.filter((item): item is string => typeof item === 'string').slice(0, 5)
      : [],
    intent: typeof parsed?.intent === 'string' ? parsed.intent : '',
    generatedAt: new Date().toISOString(),
  };

  await prisma.contact.update({
    where: { id: contact.id },
    data: { profile },
  });
  return profile;
}

/**
 * Escapa uma célula de CSV (pt-BR, separador `;`). Além das aspas, neutraliza
 * INJEÇÃO DE FÓRMULA: valores de contato (nome, e-mail, notas) que começam
 * com `=`, `+`, `-`, `@`, TAB ou CR viram fórmula no Excel/LibreOffice ao
 * abrir o arquivo — o apóstrofo inicial força o interpretador a tratar a
 * célula como texto.
 */
export { escapeCsvCell } from './contacts-csv';

/** CSV de todos os contatos (separador ; — convenção pt-BR/Excel). */
export const exportContactsCsv = cache(
  async (tenantId: string, input: { type: 'ALL' | ContactTypeKey; q: string }): Promise<string> => {
    const where: Record<string, unknown> = { tenantId };
    if (input.type !== 'ALL') where.type = input.type;
    const query = input.q.trim().slice(0, 100);
    if (query.length > 0) {
      where.OR = [
        { name: { contains: query, mode: 'insensitive' } },
        { phone: { contains: query } },
        { email: { contains: query, mode: 'insensitive' } },
      ];
    }
    const contacts = await prisma.contact.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      select: {
        name: true,
        phone: true,
        email: true,
        type: true,
        notes: true,
        createdAt: true,
        conversations: {
          where: { deletedAt: null },
          orderBy: { lastMessageAt: 'desc' },
          take: 1,
          select: { status: true, lastMessageAt: true },
        },
      },
    });

    const STATUS_LABELS: Record<string, string> = {
      OPEN: 'Em andamento',
      UNREAD: 'Não lido',
      RESOLVED: 'Resolvido',
      AWAITING_HUMAN: 'Aguardando humano',
      HUMAN_ACTIVE: 'Atendimento humano',
    };

    const lines = [
      'nome;telefone;e-mail;tipo;status_ultima_conversa;ultima_atividade;notas',
      ...contacts.map((contact) =>
        [
          escapeCsvCell(contact.name),
          escapeCsvCell(contact.phone),
          escapeCsvCell(contact.email),
          contact.type === 'CLIENT' ? 'Cliente' : 'Lead',
          contact.conversations[0]
            ? escapeCsvCell(STATUS_LABELS[contact.conversations[0].status] ?? '')
            : '',
          contact.conversations[0]?.lastMessageAt
            ? contact.conversations[0].lastMessageAt.toISOString()
            : '',
          escapeCsvCell(contact.notes),
        ].join(';'),
      ),
    ];
    return `﻿${lines.join('\r\n')}`;
  },
);
