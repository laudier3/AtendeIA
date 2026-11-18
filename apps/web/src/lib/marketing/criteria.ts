// ─── Critérios de segmentação comportamental (Marketing Autônomo) ──
// Regras versionadas avaliadas sobre dados REAIS do tenant (mensagens,
// agendamentos, pagamentos, campanhas). NUNCA dados inventados: cada
// regra tem uma query escopada por tenantId e a interseção é calculada
// em memória com cap. O envio sempre re-valida opt-out/janela no
// pipeline — o segmento é só o público CANDIDATO.
// Worker-safe (sem server-only/next/*).

import { prisma, Prisma } from '@smartatende/database';

import type { ContactStageKey, TemperatureKey } from '@/lib/commercial/stages';

export type SegmentRule =
  | { kind: 'stage'; stage: ContactStageKey }
  | { kind: 'temperature'; temperature: TemperatureKey }
  | { kind: 'client' }
  | { kind: 'interested_in'; interest: string }
  | { kind: 'inactive_days'; minDays: number; maxDays?: number }
  | { kind: 'bought_service'; serviceId: string }
  | { kind: 'requested_quote' }
  | { kind: 'recurring' }
  | { kind: 'high_value'; minCents: number }
  | { kind: 'received_campaign' };

export type SegmentCriteria = { version: 1; rules: SegmentRule[] };

export const SEGMENT_MAX_MEMBERS = 2000;

const STAGES: ContactStageKey[] = [
  'NEW',
  'QUALIFYING',
  'INTERESTED',
  'NEGOTIATING',
  'CLIENT',
  'INACTIVE',
  'RECOVERABLE',
  'LOST',
];
const TEMPERATURES: TemperatureKey[] = ['HOT', 'WARM', 'COLD'];

/** Parse defensivo: critério estranho (incl. vindo do LLM) vira null. */
export function parseSegmentCriteria(raw: unknown): SegmentCriteria | null {
  if (raw === null || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const rules = Array.isArray(value['rules']) ? value['rules'] : null;
  if (!rules || rules.length === 0) return null;

  const parsed: SegmentRule[] = [];
  for (const item of rules) {
    if (item === null || typeof item !== 'object') return null;
    const rule = item as Record<string, unknown>;
    switch (rule['kind']) {
      case 'stage':
        if (
          typeof rule['stage'] === 'string' &&
          STAGES.includes(rule['stage'] as ContactStageKey)
        ) {
          parsed.push({ kind: 'stage', stage: rule['stage'] as ContactStageKey });
        }
        break;
      case 'temperature':
        if (
          typeof rule['temperature'] === 'string' &&
          TEMPERATURES.includes(rule['temperature'] as TemperatureKey)
        ) {
          parsed.push({ kind: 'temperature', temperature: rule['temperature'] as TemperatureKey });
        }
        break;
      case 'client':
        parsed.push({ kind: 'client' });
        break;
      case 'interested_in':
        if (typeof rule['interest'] === 'string' && rule['interest'].trim().length > 0) {
          parsed.push({ kind: 'interested_in', interest: rule['interest'].trim().slice(0, 60) });
        }
        break;
      case 'inactive_days': {
        const minDays = Number(rule['minDays']);
        const maxDays = rule['maxDays'] === undefined ? undefined : Number(rule['maxDays']);
        if (Number.isFinite(minDays) && minDays > 0) {
          parsed.push({
            kind: 'inactive_days',
            minDays: Math.min(Math.round(minDays), 3650),
            ...(Number.isFinite(maxDays)
              ? { maxDays: Math.min(Math.round(maxDays as number), 3650) }
              : {}),
          });
        }
        break;
      }
      case 'bought_service':
        if (typeof rule['serviceId'] === 'string' && /^[0-9a-f-]{36}$/i.test(rule['serviceId'])) {
          parsed.push({ kind: 'bought_service', serviceId: rule['serviceId'] });
        }
        break;
      case 'requested_quote':
        parsed.push({ kind: 'requested_quote' });
        break;
      case 'recurring':
        parsed.push({ kind: 'recurring' });
        break;
      case 'high_value': {
        const minCents = Number(rule['minCents']);
        if (Number.isFinite(minCents) && minCents > 0) {
          parsed.push({ kind: 'high_value', minCents: Math.round(minCents) });
        }
        break;
      }
      case 'received_campaign':
        parsed.push({ kind: 'received_campaign' });
        break;
      default:
        return null;
    }
  }
  return parsed.length > 0 ? { version: 1, rules: parsed } : null;
}

/** Descrição pt-BR para a UI (transparência do público). */
export function describeSegmentRule(rule: SegmentRule): string {
  switch (rule.kind) {
    case 'stage':
      return `etapa "${rule.stage}"`;
    case 'temperature':
      return `temperatura ${rule.temperature === 'HOT' ? 'quente' : rule.temperature === 'WARM' ? 'morna' : 'fria'}`;
    case 'client':
      return 'já é cliente';
    case 'interested_in':
      return `demonstrou interesse em "${rule.interest}"`;
    case 'inactive_days':
      return rule.maxDays
        ? `sem atividade há ${rule.minDays}–${rule.maxDays} dias`
        : `sem atividade há mais de ${rule.minDays} dias`;
    case 'bought_service':
      return 'contratou o serviço do segmento';
    case 'requested_quote':
      return 'pediu orçamento/preço em alguma conversa';
    case 'recurring':
      return 'cliente recorrente (2+ agendamentos)';
    case 'high_value':
      return `alto valor (R$ ${(rule.minCents / 100).toFixed(2)} ou mais em pagamentos)`;
    case 'received_campaign':
      return 'recebeu campanha anterior';
  }
}

const QUOTE_KEYWORDS = ['quanto custa', 'preço', 'valor', 'orçamento', 'orcamento'];

/** Uma regra → ids de contatos (query escopada por tenant). */
async function evaluateRule(tenantId: string, rule: SegmentRule): Promise<Set<string>> {
  const ids = new Set<string>();
  switch (rule.kind) {
    case 'stage':
    case 'temperature': {
      const field = rule.kind === 'stage' ? 'commercialStage' : 'temperature';
      const contacts = await prisma.contact.findMany({
        where: { tenantId, [field]: rule.kind === 'stage' ? rule.stage : rule.temperature },
        select: { id: true },
      });
      for (const contact of contacts) ids.add(contact.id);
      break;
    }
    case 'client': {
      const contacts = await prisma.contact.findMany({
        where: { tenantId, type: 'CLIENT' },
        select: { id: true },
      });
      for (const contact of contacts) ids.add(contact.id);
      break;
    }
    case 'interested_in': {
      // Interesse declarado: perfil gerado por IA OU memória determinística.
      const interest = rule.interest.toLowerCase();
      const candidates = await prisma.contact.findMany({
        where: {
          tenantId,
          OR: [{ profile: { not: Prisma.DbNull } }, { preferences: { not: Prisma.DbNull } }],
        },
        select: { id: true, profile: true, preferences: true },
        take: SEGMENT_MAX_MEMBERS * 3,
      });
      for (const contact of candidates) {
        const texts: string[] = [];
        const profile = contact.profile as { interests?: unknown } | null;
        const preferences = contact.preferences as { interests?: unknown } | null;
        if (Array.isArray(profile?.interests)) {
          for (const item of profile.interests) if (typeof item === 'string') texts.push(item);
        }
        if (Array.isArray(preferences?.interests)) {
          for (const item of preferences.interests) if (typeof item === 'string') texts.push(item);
        }
        if (texts.some((text) => text.toLowerCase().includes(interest))) ids.add(contact.id);
      }
      break;
    }
    case 'inactive_days': {
      // Última atividade REAL = mensagem mais recente (o lastMessageAt da
      // conversa é desnormalizado do write path — não confiar para regras).
      const groups = await prisma.message.groupBy({
        by: ['conversationId'],
        where: { deletedAt: null, conversation: { tenantId, deletedAt: null } },
        _max: { createdAt: true },
      });
      const conversations = await prisma.conversation.findMany({
        where: {
          id: { in: groups.map((group) => group.conversationId) },
          tenantId,
          deletedAt: null,
        },
        select: { id: true, contactId: true },
      });
      const contactByConversation = new Map(
        conversations.map((conversation) => [conversation.id, conversation.contactId]),
      );
      const now = Date.now();
      for (const group of groups) {
        const contactId = contactByConversation.get(group.conversationId);
        if (!contactId || !group._max.createdAt) continue;
        const days = (now - group._max.createdAt.getTime()) / (24 * 60 * 60 * 1000);
        if (days >= rule.minDays && (rule.maxDays === undefined || days <= rule.maxDays)) {
          ids.add(contactId);
        }
      }
      break;
    }
    case 'bought_service': {
      const appointments = await prisma.appointment.findMany({
        where: { tenantId, serviceId: rule.serviceId, status: { in: ['CONFIRMED', 'COMPLETED'] } },
        select: { contactId: true },
        distinct: ['contactId'],
      });
      for (const appointment of appointments) {
        if (appointment.contactId) ids.add(appointment.contactId);
      }
      break;
    }
    case 'requested_quote': {
      const messages = await prisma.message.findMany({
        where: {
          direction: 'INBOUND',
          deletedAt: null,
          conversation: { tenantId, deletedAt: null },
          OR: QUOTE_KEYWORDS.map((keyword) => ({
            body: { contains: keyword, mode: 'insensitive' },
          })),
        },
        select: { conversation: { select: { contactId: true } } },
        take: SEGMENT_MAX_MEMBERS * 10,
      });
      for (const message of messages) {
        const contactId = message.conversation.contactId;
        if (contactId) ids.add(contactId);
      }
      break;
    }
    case 'recurring': {
      const groups = await prisma.appointment.groupBy({
        by: ['contactId'],
        where: { tenantId, status: { in: ['CONFIRMED', 'COMPLETED'] } },
        _count: { _all: true },
      });
      for (const group of groups) {
        if (group.contactId && group._count._all >= 2) ids.add(group.contactId);
      }
      break;
    }
    case 'high_value': {
      const groups = await prisma.payment.groupBy({
        by: ['contactId'],
        where: { tenantId, contactId: { not: null }, status: 'PAID' },
        _sum: { amountCents: true },
      });
      for (const group of groups) {
        if (group.contactId && (group._sum.amountCents ?? 0) >= rule.minCents) {
          ids.add(group.contactId);
        }
      }
      break;
    }
    case 'received_campaign': {
      const recipients = await prisma.campaignRecipient.findMany({
        where: { status: 'SENT', contactId: { not: null }, campaign: { tenantId } },
        select: { contactId: true },
        distinct: ['contactId'],
        take: SEGMENT_MAX_MEMBERS,
      });
      for (const recipient of recipients) {
        if (recipient.contactId) ids.add(recipient.contactId);
      }
      break;
    }
  }
  return ids;
}

/** Avalia os critérios (interseção de todas as regras) e devolve os ids. */
export async function evaluateSegment(
  tenantId: string,
  criteria: SegmentCriteria,
  cap = SEGMENT_MAX_MEMBERS,
): Promise<string[]> {
  const sets = await Promise.all(criteria.rules.map((rule) => evaluateRule(tenantId, rule)));
  let result = sets[0] ?? new Set<string>();
  for (const set of sets.slice(1)) {
    const next = new Set<string>();
    for (const id of result) if (set.has(id)) next.add(id);
    result = next;
    if (result.size === 0) break;
  }
  return [...result].slice(0, cap);
}

/** Recálculo do segmento: substitui os membros e atualiza o snapshot. */
export async function computeSegment(tenantId: string, segmentId: string): Promise<number> {
  const segment = await prisma.audienceSegment.findFirst({
    where: { id: segmentId, tenantId },
    select: { id: true, criteria: true },
  });
  if (!segment) throw new Error('Segmento não encontrado.');

  const criteria = parseSegmentCriteria(segment.criteria);
  if (!criteria) throw new Error('Critérios do segmento inválidos.');

  const contactIds = await evaluateSegment(tenantId, criteria);
  await prisma.$transaction([
    prisma.audienceSegmentContact.deleteMany({ where: { segmentId } }),
    prisma.audienceSegmentContact.createMany({
      data: contactIds.map((contactId) => ({ segmentId, contactId, tenantId })),
    }),
    prisma.audienceSegment.update({
      where: { id: segmentId },
      data: { size: contactIds.length, lastComputedAt: new Date() },
    }),
  ]);
  return contactIds.length;
}

/** Membros materializados (usado na materialização da campanha). */
export async function listSegmentMemberContactIds(
  tenantId: string,
  segmentId: string,
): Promise<string[]> {
  const members = await prisma.audienceSegmentContact.findMany({
    where: { segmentId, tenantId },
    select: { contactId: true },
    take: SEGMENT_MAX_MEMBERS,
  });
  return members.map((member) => member.contactId);
}
