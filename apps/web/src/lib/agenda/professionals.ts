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

import { prisma } from '@smartatende/database';

import { readPlanLimit } from '@/lib/plan-limits';
import { ACTIVE_SUBSCRIPTION_STATUSES, NoActiveSubscriptionError } from '@/lib/subscription-core';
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
  constructor(limit: number) {
    super(
      `Seu plano permite no máximo ${limit} ${limit === 1 ? 'profissional ativo' : 'profissionais ativos'}. Desative um profissional ou faça upgrade do plano.`,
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

export type ProfessionalServiceLink = { id: string; name: string };

export type ProfessionalView = {
  id: string;
  name: string;
  role: string | null;
  active: boolean;
  services: ProfessionalServiceLink[];
};

const PROFESSIONAL_INCLUDE = {
  services: { select: { id: true, name: true }, orderBy: { name: 'asc' as const } },
};

/** Profissionais do tenant (ativos primeiro, depois por nome). */
export async function listProfessionals(
  tenantId: string,
  opts: { includeInactive?: boolean } = {},
): Promise<ProfessionalView[]> {
  const rows = await prisma.professional.findMany({
    where: { tenantId, ...(opts.includeInactive ? {} : { active: true }) },
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
    include: PROFESSIONAL_INCLUDE,
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    active: row.active,
    services: row.services,
  }));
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
  /** IDs de serviços DO TENANT a vincular (validados aqui). */
  serviceIds?: string[];
};

export type UpdateProfessionalInput = {
  name?: string;
  role?: string | null;
  active?: boolean;
  /** Substitui o conjunto de vínculos de serviço. */
  serviceIds?: string[];
};

/** IDs de serviços válidos do tenant (os de fora são descartados? NÃO —
 * aqui o caller já validou escopo via sessão; ids de outro tenant simples
 * não batem na query e o update os ignora silenciosamente). */
async function assertServicesOfTenant(
  tenantId: string,
  serviceIds: string[] | undefined,
): Promise<string[] | undefined> {
  if (serviceIds === undefined) return undefined;
  if (serviceIds.length === 0) return [];
  const rows = await prisma.service.findMany({
    where: { tenantId, id: { in: serviceIds } },
    select: { id: true },
  });
  return rows.map((row) => row.id);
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
  if (activeCount >= limit) throw new ProfessionalLimitReachedError(limit);

  const serviceIds = await assertServicesOfTenant(tenantId, input.serviceIds);
  try {
    const row = await prisma.professional.create({
      data: {
        tenantId,
        name: input.name.trim(),
        ...(input.role?.trim() ? { role: input.role.trim() } : {}),
        ...(serviceIds && serviceIds.length > 0
          ? { services: { connect: serviceIds.map((id) => ({ id })) } }
          : {}),
      },
      include: PROFESSIONAL_INCLUDE,
    });
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      active: row.active,
      services: row.services,
    };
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
  // updateMany não suporta `services.set` aninhado).
  const owned = await prisma.professional.findFirst({
    where: { id: professionalId, tenantId },
    select: { id: true },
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
      if (activeCount >= limit) throw new ProfessionalLimitReachedError(limit);
    }
  }

  const serviceIds = await assertServicesOfTenant(tenantId, input.serviceIds);
  try {
    const row = await prisma.professional.update({
      where: { id: professionalId },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.role !== undefined ? { role: input.role?.trim() || null } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(serviceIds !== undefined
          ? { services: { set: serviceIds.map((id) => ({ id })) } }
          : {}),
      },
      include: PROFESSIONAL_INCLUDE,
    });
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      active: row.active,
      services: row.services,
    };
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
  const conflicting = await prisma.appointment.findFirst({
    where: {
      tenantId,
      professionalId,
      date,
      startMinutes: { gte: blockedFrom, lt: blockedUntil },
    },
    select: { startMinutes: true },
  });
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
