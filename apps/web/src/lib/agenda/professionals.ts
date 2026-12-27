// ─── Profissionais da agenda (Feature 5) ───────────────────────────
// Worker-safe (sem server-only): consumido pelas tools da IA e pelas
// server actions do painel. Regras:
//   - TUDO escopado por tenantId (a sessão valida; aqui nunca se confia
//     em id solto — anti-IDOR);
//   - desativar NÃO apaga histórico: agendamentos/bloqueios/janelas
//     ficam; só a oferta de novos horários para;
//   - serviços vinculados validados como sendo DO tenant;
//   - bloqueios (pausas/férias) NÃO podem invalidar agendamentos já
//     marcados — recusa com erro honesto;
//   - limite de profissionais do plano (readPlanLimit) conta ATIVOS.

import { prisma, Prisma } from '@smartatende/database';

import { readPlanLimit } from '@/lib/plan-limits';
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  NoActiveSubscriptionError,
  planLimitHint,
} from '@/lib/subscription-core';
import { deleteProfessionalPhoto } from '@/lib/agenda/professional-photos';
import { validateBlockRange } from './scheduling-core';

/** P2002 = violação de unicidade. Cópia local (este arquivo é worker-safe). */
function isP2002(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/** Plano sem assinatura ativa não pode cadastrar profissional (gate de
 * acesso — mesmo padrão das conexões WhatsApp). */
export class ProfessionalLimitReachedError extends Error {
  constructor(limit: number, planCode?: string | null) {
    const hint = planLimitHint(planCode);
    super(
      `Seu plano permite no máximo ${limit} ${limit === 1 ? 'profissional ativo' : 'profissionais ativos'}. ${hint}`.trim(),
    );
    this.name = 'ProfessionalLimitReachedError';
  }
}

/** Nome de profissional já usado no tenant (P2002 — reative em vez de
 * recadastrar). */
export class ProfessionalNameTakenError extends Error {
  constructor() {
    super('Já existe um profissional com este nome. Reative ou renomeie.');
    this.name = 'ProfessionalNameTakenError';
  }
}

/** Vínculo profissional↔serviço com overrides (procedimentos que o
 * profissional realiza). Duração/intervalo/preço null = herdam do serviço
 * (e depois do profissional/agenda). */
export type ProfessionalServiceLinkInput = {
  serviceId: string;
  /** Override da duração do atendimento (30–720, múltiplo de 30). */
  durationMinutes?: number | null;
  /** Override do intervalo entre atendimentos (≥ 0). */
  gapMinutes?: number | null;
  /** Preço do procedimento neste profissional (em centavos; null = sob
   * consulta). */
  priceCents?: number | null;
  /** Disponibilidade do procedimento neste profissional. */
  available?: boolean;
  status?: 'ACTIVE' | 'INACTIVE';
  /** Observações internas do vínculo (nunca vão para a IA/cliente). */
  notes?: string | null;
};

export type ProfessionalServiceLink = {
  /** Id do SERVIÇO (compatível com selects legados). */
  id: string;
  name: string;
  /** Id da LINHA de vínculo (para edição cirúrgica do override). */
  linkId: string;
  durationMinutes: number | null;
  gapMinutes: number | null;
  priceCents: number | null;
  available: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  notes: string | null;
};

export type ProfessionalView = {
  id: string;
  name: string;
  role: string | null;
  active: boolean;
  services: ProfessionalServiceLink[];
  /** URL da foto/avatar do profissional. */
  avatarUrl: string | null;
  /** Origem da foto: link externo ou upload interno (null = sem foto). */
  avatarType: 'URL' | 'UPLOAD' | null;
  /** Apresentação do profissional (formação, especialidades…). */
  description: string | null;
  phone: string | null;
  email: string | null;
  /** Duração padrão dos atendimentos dele (vence a da agenda). */
  defaultDurationMinutes: number | null;
  /** Intervalo entre atendimentos dele (vence o da agenda). */
  gapMinutes: number | null;
  /** Observações internas (nunca vão para a IA/cliente). */
  internalNotes: string | null;
};

/** Campos de cadastro/edição além dos básicos (módulo profissional). */
const PROFESSIONAL_EXTRA_FIELDS = {
  avatarUrl: true,
  avatarType: true,
  description: true,
  phone: true,
  email: true,
  defaultDurationMinutes: true,
  gapMinutes: true,
  internalNotes: true,
} as const;

const SERVICE_LINK_VIEW_SELECT = {
  id: true,
  durationMinutes: true,
  gapMinutes: true,
  priceCents: true,
  available: true,
  status: true,
  notes: true,
  service: { select: { id: true, name: true } },
} as const;

const PROFESSIONAL_SELECT = {
  id: true,
  name: true,
  role: true,
  active: true,
  serviceLinks: {
    select: SERVICE_LINK_VIEW_SELECT,
    orderBy: { service: { name: 'asc' as const } },
  },
  ...PROFESSIONAL_EXTRA_FIELDS,
} as const;

type ProfessionalRow = Prisma.ProfessionalGetPayload<{ select: typeof PROFESSIONAL_SELECT }>;

function toProfessionalView(row: ProfessionalRow): ProfessionalView {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    active: row.active,
    services: row.serviceLinks.map((link) => ({
      id: link.service.id,
      name: link.service.name,
      linkId: link.id,
      durationMinutes: link.durationMinutes,
      gapMinutes: link.gapMinutes,
      priceCents: link.priceCents,
      available: link.available,
      status: link.status,
      notes: link.notes,
    })),
    avatarUrl: row.avatarUrl,
    avatarType: row.avatarType,
    description: row.description,
    phone: row.phone,
    email: row.email,
    defaultDurationMinutes: row.defaultDurationMinutes,
    gapMinutes: row.gapMinutes,
    internalNotes: row.internalNotes,
  };
}

/** Profissionais do tenant (ativos primeiro, depois por nome). */
export async function listProfessionals(
  tenantId: string,
  opts: { includeInactive?: boolean } = {},
): Promise<ProfessionalView[]> {
  const rows = await prisma.professional.findMany({
    where: { tenantId, ...(opts.includeInactive ? {} : { active: true }) },
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
    select: PROFESSIONAL_SELECT,
  });
  return rows.map(toProfessionalView);
}

/** Profissional ATIVO do tenant por nome (match contém, insensível a
 * maiúsculas) — a IA recebe nomes, nunca ids. */
export async function resolveProfessionalByName(
  tenantId: string,
  name: string,
): Promise<{ id: string; name: string } | null> {
  const row = await prisma.professional.findFirst({
    where: {
      tenantId,
      active: true,
      name: { contains: name, mode: 'insensitive' },
    },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  return row ? { id: row.id, name: row.name } : null;
}

export type CreateProfessionalInput = {
  name: string;
  role?: string;
  /** Procedimentos que o profissional realiza (vínculos com o catálogo
   * central, cada um com seus overrides). Validados como DO tenant. */
  serviceLinks?: ProfessionalServiceLinkInput[];
  avatarUrl?: string;
  /** Origem da foto (par do avatarUrl — o form sempre envia os dois). */
  avatarType?: 'URL' | 'UPLOAD' | null;
  description?: string;
  phone?: string;
  email?: string;
  /** Duração padrão dos atendimentos (30–720, múltiplo de 30). */
  defaultDurationMinutes?: number;
  /** Intervalo entre atendimentos (≥ 0). */
  gapMinutes?: number;
  internalNotes?: string;
};

export type UpdateProfessionalInput = {
  name?: string;
  role?: string | null;
  active?: boolean;
  /** Substitui o conjunto de vínculos de serviço (com overrides). */
  serviceLinks?: ProfessionalServiceLinkInput[];
  avatarUrl?: string | null;
  /** Origem da foto (null junto com avatarUrl null = remover foto). */
  avatarType?: 'URL' | 'UPLOAD' | null;
  description?: string | null;
  phone?: string | null;
  email?: string | null;
  defaultDurationMinutes?: number | null;
  gapMinutes?: number | null;
  internalNotes?: string | null;
};

/** Vínculos válidos: serviços DO tenant (ids de fora são descartados —
 * aqui o caller já validou escopo via sessão; ids de outro tenant simples
 * não batem na query) e SEM repetição (a unicidade do vínculo é por
 * par profissional+serviço — repetir quebraria o createMany). */
async function assertServiceLinksOfTenant(
  tenantId: string,
  links: ProfessionalServiceLinkInput[] | undefined,
): Promise<ProfessionalServiceLinkInput[] | undefined> {
  if (links === undefined) return undefined;
  if (links.length === 0) return [];
  const ids = [...new Set(links.map((link) => link.serviceId))];
  const rows = await prisma.service.findMany({
    where: { tenantId, id: { in: ids } },
    select: { id: true },
  });
  const owned = new Set(rows.map((row) => row.id));
  const seen = new Set<string>();
  const result: ProfessionalServiceLinkInput[] = [];
  for (const link of links) {
    if (!owned.has(link.serviceId) || seen.has(link.serviceId)) continue;
    seen.add(link.serviceId);
    result.push(link);
  }
  return result;
}

/** Campos do vínculo sem os escalares de relação (tenantId vem do caller;
 * professionalId o Prisma preenche no create aninhado / o caller passa no
 * createMany). null = herda do serviço — o campo só entra com valor
 * explícito. */
function serviceLinkData(links: ProfessionalServiceLinkInput[]) {
  return links.map((link) => ({
    serviceId: link.serviceId,
    ...(link.durationMinutes != null ? { durationMinutes: link.durationMinutes } : {}),
    ...(link.gapMinutes != null ? { gapMinutes: link.gapMinutes } : {}),
    ...(link.priceCents != null ? { priceCents: link.priceCents } : {}),
    ...(link.available !== undefined ? { available: link.available } : {}),
    ...(link.status ? { status: link.status } : {}),
    ...(link.notes?.trim() ? { notes: link.notes.trim() } : {}),
  }));
}

/** Cadastra um profissional. Limite do plano conta ATIVOS; sem assinatura
 * ativa não cadastra (gate central). Nome único por tenant (P2002 → erro
 * amigável). */
export async function createProfessional(
  tenantId: string,
  input: CreateProfessionalInput,
): Promise<ProfessionalView> {
  const subscription = await prisma.subscription.findUnique({
    where: { tenantId },
    include: { plan: true },
  });
  if (subscription === null || !ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
    throw new NoActiveSubscriptionError();
  }
  const limit = readPlanLimit(subscription.plan.limits, 'professionals');
  const activeCount = await prisma.professional.count({ where: { tenantId, active: true } });
  if (activeCount >= limit) throw new ProfessionalLimitReachedError(limit, subscription.plan.code);

  const serviceLinks = await assertServiceLinksOfTenant(tenantId, input.serviceLinks);
  const photoUrl = input.avatarUrl?.trim() || null;
  try {
    const row = await prisma.professional.create({
      data: {
        tenantId,
        name: input.name.trim(),
        ...(input.role?.trim() ? { role: input.role.trim() } : {}),
        ...(photoUrl
          ? { avatarUrl: photoUrl, ...(input.avatarType ? { avatarType: input.avatarType } : {}) }
          : {}),
        ...(input.description?.trim() ? { description: input.description.trim() } : {}),
        ...(input.phone?.trim() ? { phone: input.phone.trim() } : {}),
        ...(input.email?.trim() ? { email: input.email.trim() } : {}),
        ...(input.defaultDurationMinutes !== undefined
          ? { defaultDurationMinutes: input.defaultDurationMinutes }
          : {}),
        ...(input.gapMinutes !== undefined ? { gapMinutes: input.gapMinutes } : {}),
        ...(input.internalNotes?.trim() ? { internalNotes: input.internalNotes.trim() } : {}),
        ...(serviceLinks && serviceLinks.length > 0
          ? {
              serviceLinks: {
                create: serviceLinkData(serviceLinks).map((data) => ({ ...data, tenantId })),
              },
            }
          : {}),
      },
      select: PROFESSIONAL_SELECT,
    });
    return toProfessionalView(row);
  } catch (error) {
    if (isP2002(error)) {
      throw new ProfessionalNameTakenError();
    }
    throw error;
  }
}

/** Edita (nome/cargo/ativo/vínculos) — escopo tenantId no where
 * (updateMany: o where por id+tenantId não é unique para `update`). */
export async function updateProfessional(
  tenantId: string,
  professionalId: string,
  input: UpdateProfessionalInput,
): Promise<ProfessionalView | null> {
  // Escopo do tenant validado ANTES (o where do update é só por id —
  // updateMany não suporta `services.set` aninhado). A foto antiga vem
  // junto: se era upload, o arquivo antigo sai SÓ DEPOIS do update
  // (ordem anti-perda — se o update falhar, a foto antiga continua
  // válida e o novo arquivo vira órfão inofensivo).
  const owned = await prisma.professional.findFirst({
    where: { id: professionalId, tenantId },
    select: { id: true, avatarUrl: true, avatarType: true },
  });
  if (!owned) return null;

  // Reativar também respeita o limite do plano (senão o gate do cadastro
  // seria contornável desativando e reativando).
  if (input.active === true) {
    const subscription = await prisma.subscription.findUnique({
      where: { tenantId },
      include: { plan: true },
    });
    if (subscription !== null && ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
      const limit = readPlanLimit(subscription.plan.limits, 'professionals');
      const activeCount = await prisma.professional.count({ where: { tenantId, active: true } });
      if (activeCount >= limit)
        throw new ProfessionalLimitReachedError(limit, subscription.plan.code);
    }
  }

  const serviceLinks = await assertServiceLinksOfTenant(tenantId, input.serviceLinks);
  // Foto: url vazia remove (e derruba o tipo junto); tipo acompanha a url
  // quando enviado pelo form (o widget sempre envia o par).
  const nextAvatarUrl = input.avatarUrl !== undefined ? input.avatarUrl?.trim() || null : undefined;
  const nextAvatarType =
    nextAvatarUrl === null ? null : input.avatarType !== undefined ? input.avatarType : undefined;
  try {
    // Vínculos: substituição do conjunto em TRANSAÇÃO (update → deleteMany
    // → createMany) — nunca deixar o profissional com metade dos vínculos.
    const row = await prisma.$transaction(async (tx) => {
      await tx.professional.update({
        where: { id: professionalId },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.role !== undefined ? { role: input.role?.trim() || null } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
          ...(nextAvatarUrl !== undefined ? { avatarUrl: nextAvatarUrl } : {}),
          ...(nextAvatarType !== undefined ? { avatarType: nextAvatarType } : {}),
          ...(input.description !== undefined
            ? { description: input.description?.trim() || null }
            : {}),
          ...(input.phone !== undefined ? { phone: input.phone?.trim() || null } : {}),
          ...(input.email !== undefined ? { email: input.email?.trim() || null } : {}),
          ...(input.defaultDurationMinutes !== undefined
            ? { defaultDurationMinutes: input.defaultDurationMinutes }
            : {}),
          ...(input.gapMinutes !== undefined ? { gapMinutes: input.gapMinutes } : {}),
          ...(input.internalNotes !== undefined
            ? { internalNotes: input.internalNotes?.trim() || null }
            : {}),
        },
      });
      if (serviceLinks !== undefined) {
        await tx.professionalService.deleteMany({ where: { tenantId, professionalId } });
        if (serviceLinks.length > 0) {
          await tx.professionalService.createMany({
            data: serviceLinkData(serviceLinks).map((data) => ({
              ...data,
              tenantId,
              professionalId,
            })),
          });
        }
      }
      return tx.professional.findUniqueOrThrow({
        where: { id: professionalId },
        select: PROFESSIONAL_SELECT,
      });
    });
    // Foto antiga por upload: o arquivo sai DEPOIS do banco apontar para
    // a nova foto (substituição/remoção confirmada). Falha na remoção não
    // derruba o fluxo — deleteProfessionalPhoto é tolerante.
    if (
      owned.avatarType === 'UPLOAD' &&
      owned.avatarUrl &&
      owned.avatarUrl !== (row.avatarUrl ?? null)
    ) {
      await deleteProfessionalPhoto(tenantId, owned.avatarUrl);
    }
    return toProfessionalView(row);
  } catch (error) {
    if (isP2002(error)) {
      throw new ProfessionalNameTakenError();
    }
    throw error;
  }
}

export type ProfessionalBlockInput = {
  date: string; // 'YYYY-MM-DD'
  /** null = dia inteiro (férias/folga). */
  startMinutes?: number | null;
  endMinutes?: number | null;
  reason?: string;
};

export type ProfessionalBlockView = {
  id: string;
  date: string;
  startMinutes: number | null;
  endMinutes: number | null;
  reason: string | null;
};

export class ProfessionalBlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfessionalBlockError';
  }
}

/** Bloqueios do profissional (todos — o painel mostra e pode apagar). */
export async function listProfessionalBlocks(
  tenantId: string,
  professionalId: string,
): Promise<ProfessionalBlockView[]> {
  const rows = await prisma.professionalBlock.findMany({
    where: { tenantId, professionalId },
    orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
  });
  return rows.map((row) => ({
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    endMinutes: row.endMinutes,
    reason: row.reason,
  }));
}

/** Cria um bloqueio. Recusa se houver agendamento JÁ MARCADO do
 * profissional dentro da faixa — bloquear invalidaria o horário do
 * cliente (conflito prevenido no backend, não só na UI). */
export async function createProfessionalBlock(
  tenantId: string,
  professionalId: string,
  input: ProfessionalBlockInput,
): Promise<ProfessionalBlockView> {
  const professional = await prisma.professional.findFirst({
    where: { id: professionalId, tenantId, active: true },
    select: { id: true },
  });
  if (!professional) throw new ProfessionalBlockError('Profissional não encontrado ou inativo.');

  const rangeError = validateBlockRange(input);
  if (rangeError) throw new ProfessionalBlockError(rangeError);

  const { date, startMinutes, endMinutes, reason } = input;
  const blockedFrom = startMinutes ?? 0;
  const blockedUntil = endMinutes ?? 1440;
  // Conflito com agendamento JÁ MARCADO na faixa (sobreposição com a
  // DURAÇÃO real do atendimento — não só o startMinutes; cancelados não
  // contam): bloquear invalidaria o horário do cliente (prevenido no
  // backend, não só na UI).
  const existing = await prisma.appointment.findMany({
    where: { tenantId, professionalId, date, status: { not: 'CANCELLED' } },
    select: { startMinutes: true, durationMinutes: true },
  });
  const conflicting = existing.some(
    (appointment) =>
      appointment.startMinutes < blockedUntil &&
      appointment.startMinutes + appointment.durationMinutes > blockedFrom,
  );
  if (conflicting) {
    throw new ProfessionalBlockError(
      'Existe um agendamento marcado nesta faixa. Cancele o agendamento antes de bloquear o horário.',
    );
  }

  const row = await prisma.professionalBlock.create({
    data: {
      tenantId,
      professionalId,
      date,
      startMinutes: startMinutes ?? null,
      endMinutes: endMinutes ?? null,
      ...(reason?.trim() ? { reason: reason.trim() } : {}),
    },
  });
  return {
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    endMinutes: row.endMinutes,
    reason: row.reason,
  };
}

/** Apaga um bloqueio do profissional (escopo tenant+profissional). */
export async function deleteProfessionalBlock(
  tenantId: string,
  professionalId: string,
  blockId: string,
): Promise<boolean> {
  const deleted = await prisma.professionalBlock.deleteMany({
    where: { id: blockId, tenantId, professionalId },
  });
  return deleted.count === 1;
}

// ─── Bloqueios da EMPRESA (feriados/folgas — valem para todos) ──────

export type TenantBlockInput = {
  date: string; // 'YYYY-MM-DD'
  /** null = dia inteiro (feriado). */
  startMinutes?: number | null;
  endMinutes?: number | null;
  reason?: string;
};

export type TenantBlockView = {
  id: string;
  date: string;
  startMinutes: number | null;
  endMinutes: number | null;
  reason: string | null;
};

export class TenantBlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantBlockError';
  }
}

/** Bloqueios da empresa (todos — o painel mostra e pode apagar). */
export async function listTenantBlocks(tenantId: string): Promise<TenantBlockView[]> {
  const rows = await prisma.tenantBlock.findMany({
    where: { tenantId },
    orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
  });
  return rows.map((row) => ({
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    endMinutes: row.endMinutes,
    reason: row.reason,
  }));
}

/** Cria um bloqueio da empresa. Recusa se houver agendamento JÁ MARCADO
 * dentro da faixa (de qualquer profissional ou da agenda geral — o
 * bloqueio derruba o horário para TODOS; cancelados não contam). */
export async function createTenantBlock(
  tenantId: string,
  input: TenantBlockInput,
): Promise<TenantBlockView> {
  const rangeError = validateBlockRange(input);
  if (rangeError) throw new TenantBlockError(rangeError);

  const { date, startMinutes, endMinutes, reason } = input;
  const blockedFrom = startMinutes ?? 0;
  const blockedUntil = endMinutes ?? 1440;
  const existing = await prisma.appointment.findMany({
    where: { tenantId, date, status: { not: 'CANCELLED' } },
    select: { startMinutes: true, durationMinutes: true },
  });
  const conflicting = existing.some(
    (appointment) =>
      appointment.startMinutes < blockedUntil &&
      appointment.startMinutes + appointment.durationMinutes > blockedFrom,
  );
  if (conflicting) {
    throw new TenantBlockError(
      'Existe um agendamento marcado nesta faixa. Cancele o agendamento antes de bloquear o horário.',
    );
  }

  const row = await prisma.tenantBlock.create({
    data: {
      tenantId,
      date,
      startMinutes: startMinutes ?? null,
      endMinutes: endMinutes ?? null,
      ...(reason?.trim() ? { reason: reason.trim() } : {}),
    },
  });
  return {
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    endMinutes: row.endMinutes,
    reason: row.reason,
  };
}

/** Apaga um bloqueio da empresa (escopo tenant). */
export async function deleteTenantBlock(tenantId: string, blockId: string): Promise<boolean> {
  const deleted = await prisma.tenantBlock.deleteMany({ where: { id: blockId, tenantId } });
  return deleted.count === 1;
}
