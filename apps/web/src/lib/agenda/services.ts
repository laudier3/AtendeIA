// ─── Catálogo central de serviços (Fase 12) ────────────────────────
// Worker-safe (sem server-only): consumido pelas tools da IA, pelas
// server actions do painel, pela agenda e pelo formulário de
// profissionais. Regras:
//   - TUDO escopado por tenantId (anti-IDOR — nunca se confia em id
//     solto);
//   - desativar NÃO apaga histórico (agendamentos/vínculos/avaliações
//     ficam);
//   - kind: a EMPRESA escolhe (SERVICE agendável, PRODUCT item de venda,
//     BOTH os dois) — produto puro NUNCA vira agendamento
//     (bookAppointment recusa);
//   - campos flexíveis por segmento: duração/intervalo/preço null = sem
//     exigência / sob consulta (e-commerce não tem duração de
//     atendimento);
//   - duplicar copia o catálogo SEM vínculos de profissional (a empresa
//     decide quem realiza o novo procedimento).

import { prisma, Prisma } from '@smartatende/database';

export const SERVICE_KINDS = ['SERVICE', 'PRODUCT', 'BOTH'] as const;
export const SERVICE_MODALITIES = ['IN_PERSON', 'ONLINE', 'HOME_VISIT', 'OTHER'] as const;

export type ServiceKind = (typeof SERVICE_KINDS)[number];
export type ServiceModality = (typeof SERVICE_MODALITIES)[number];

export type ServiceInput = {
  name: string;
  description?: string | null;
  /** Categoria de organização (ex.: "Consultas", "Cortes", "Suporte"). */
  category?: string | null;
  /** Segmento do negócio (ex.: "Odontologia", "Beleza", "E-commerce"). */
  segment?: string | null;
  /** Serviço agendável, produto ou ambos (a EMPRESA escolhe). */
  kind?: ServiceKind;
  /** Modalidade do atendimento. */
  modality?: ServiceModality;
  /** Preço em centavos; null = sob consulta. */
  priceCents?: number | null;
  /** Duração típica em minutos; null = não informada. */
  durationMinutes?: number | null;
  /** Intervalo necessário após o atendimento (min). */
  gapMinutes?: number | null;
  /** Requisitos/orientações exibidos à IA/cliente. */
  requirements?: string | null;
  /** Observações internas (nunca aparecem para o cliente/IA). */
  internalNotes?: string | null;
  /** ── E-commerce — SKU da empresa (exibido na loja pública). */
  sku?: string | null;
  /** Estoque em unidades; null = sem controle. */
  stockQuantity?: number | null;
  /** Preço promocional em centavos; null = sem promoção. */
  promoPriceCents?: number | null;
  /** Foto do produto (URL https validada ou /uploads interno). */
  imageUrl?: string | null;
  /** Variações de exibição: [{ name, values: string[] }]. */
  variations?: unknown;
};

export type ServiceView = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  segment: string | null;
  kind: ServiceKind;
  modality: ServiceModality;
  priceCents: number | null;
  durationMinutes: number | null;
  gapMinutes: number | null;
  requirements: string | null;
  internalNotes: string | null;
  sku: string | null;
  stockQuantity: number | null;
  promoPriceCents: number | null;
  imageUrl: string | null;
  variations: unknown;
  active: boolean;
  sortOrder: number;
  /** Quantidade de profissionais vinculados (a UI avisa antes de
   * desativar um serviço com vínculos). */
  professionalCount: number;
};

const MAX_NAME = 120;
const MAX_TEXT = 500;
const MAX_PRICE_CENTS = 10_000_000;

/** Validação defensiva do catálogo (o action layer já valida com zod;
 * aqui o núcleo nunca aceita lixo de qualquer chamador). Devolve a
 * mensagem de erro em pt-BR ou null. */
export function validateServiceInput(input: ServiceInput): string | null {
  const name = input.name?.trim() ?? '';
  if (name.length < 2) return 'Informe o nome do serviço';
  if (name.length > MAX_NAME) return `Nome muito longo (máx. ${MAX_NAME} caracteres)`;
  if ((input.description ?? '').trim().length > MAX_TEXT) return 'Descrição muito longa';
  if ((input.category ?? '').trim().length > 120) return 'Categoria muito longa';
  if ((input.segment ?? '').trim().length > 120) return 'Segmento muito longo';
  if (input.kind && !SERVICE_KINDS.includes(input.kind)) return 'Tipo de item inválido';
  if (input.modality && !SERVICE_MODALITIES.includes(input.modality)) {
    return 'Modalidade inválida';
  }
  if (
    input.priceCents != null &&
    (!Number.isInteger(input.priceCents) ||
      input.priceCents < 0 ||
      input.priceCents > MAX_PRICE_CENTS)
  ) {
    return 'Preço inválido';
  }
  if (
    input.durationMinutes != null &&
    (!Number.isInteger(input.durationMinutes) ||
      input.durationMinutes < 1 ||
      input.durationMinutes > 1440)
  ) {
    return 'Duração inválida';
  }
  if (
    input.gapMinutes != null &&
    (!Number.isInteger(input.gapMinutes) || input.gapMinutes < 0 || input.gapMinutes > 1440)
  ) {
    return 'Intervalo inválido';
  }
  if ((input.requirements ?? '').trim().length > MAX_TEXT) return 'Requisitos muito longos';
  if ((input.internalNotes ?? '').trim().length > MAX_TEXT) {
    return 'Observações internas muito longas';
  }
  if ((input.sku ?? '').trim().length > 40) return 'SKU muito longo (máx. 40 caracteres)';
  if (
    input.stockQuantity != null &&
    (!Number.isInteger(input.stockQuantity) ||
      input.stockQuantity < 0 ||
      input.stockQuantity > 1_000_000)
  ) {
    return 'Estoque inválido';
  }
  if (
    input.promoPriceCents != null &&
    (!Number.isInteger(input.promoPriceCents) ||
      input.promoPriceCents < 0 ||
      input.promoPriceCents > MAX_PRICE_CENTS)
  ) {
    return 'Preço promocional inválido';
  }
  if (
    input.promoPriceCents != null &&
    input.priceCents != null &&
    input.promoPriceCents >= input.priceCents
  ) {
    return 'O preço promocional precisa ser menor que o preço normal';
  }
  if ((input.imageUrl ?? '').trim().length > 500) return 'Link da foto muito longo';
  return null;
}

export class ServiceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceValidationError';
  }
}

const SERVICE_VIEW_SELECT = {
  id: true,
  name: true,
  description: true,
  category: true,
  segment: true,
  kind: true,
  modality: true,
  priceCents: true,
  durationMinutes: true,
  gapMinutes: true,
  requirements: true,
  internalNotes: true,
  sku: true,
  stockQuantity: true,
  promoPriceCents: true,
  imageUrl: true,
  variations: true,
  active: true,
  sortOrder: true,
  _count: { select: { professionalLinks: true } },
} as const;

type ServiceRow = Prisma.ServiceGetPayload<{ select: typeof SERVICE_VIEW_SELECT }>;

function toServiceView(row: ServiceRow): ServiceView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    segment: row.segment,
    kind: row.kind,
    modality: row.modality,
    priceCents: row.priceCents,
    durationMinutes: row.durationMinutes,
    gapMinutes: row.gapMinutes,
    requirements: row.requirements,
    internalNotes: row.internalNotes,
    sku: row.sku,
    stockQuantity: row.stockQuantity,
    promoPriceCents: row.promoPriceCents,
    imageUrl: row.imageUrl,
    variations: row.variations,
    active: row.active,
    sortOrder: row.sortOrder,
    professionalCount: row._count.professionalLinks,
  };
}

/** Campos do input normalizados para escrita (vazios viram null). */
function serviceWriteData(tenantId: string, input: ServiceInput) {
  const trim = (value: string | null | undefined) => value?.trim() || null;
  return {
    tenantId,
    name: input.name.trim(),
    description: trim(input.description),
    category: trim(input.category),
    segment: trim(input.segment),
    kind: input.kind ?? 'SERVICE',
    modality: input.modality ?? 'IN_PERSON',
    priceCents: input.priceCents ?? null,
    durationMinutes: input.durationMinutes ?? null,
    gapMinutes: input.gapMinutes ?? null,
    requirements: trim(input.requirements),
    internalNotes: trim(input.internalNotes),
    sku: trim(input.sku),
    stockQuantity: input.stockQuantity ?? null,
    promoPriceCents: input.promoPriceCents ?? null,
    imageUrl: trim(input.imageUrl),
    ...(input.variations !== undefined && input.variations !== null
      ? { variations: input.variations as Prisma.InputJsonValue }
      : {}),
  };
}

export type ListServicesOptions = {
  /** Busca por nome (contém, insensível a maiúsculas). */
  search?: string;
  /** Filtra por categoria exata. */
  category?: string;
  /** Inclui inativos (o painel precisa deles para reativar). */
  includeInactive?: boolean;
};

/** Catálogo do tenant (por categoria, depois sortOrder, depois nome). */
export async function listServices(
  tenantId: string,
  opts: ListServicesOptions = {},
): Promise<ServiceView[]> {
  const rows = await prisma.service.findMany({
    where: {
      tenantId,
      ...(opts.includeInactive ? {} : { active: true }),
      ...(opts.search?.trim()
        ? { name: { contains: opts.search.trim(), mode: 'insensitive' } }
        : {}),
      ...(opts.category ? { category: opts.category } : {}),
    },
    orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    select: SERVICE_VIEW_SELECT,
  });
  return rows.map(toServiceView);
}

/** Categorias em uso (distintas, ordenadas) para os filtros da UI. */
export async function listServiceCategories(tenantId: string): Promise<string[]> {
  const rows = await prisma.service.findMany({
    where: { tenantId, active: true, category: { not: null } },
    distinct: ['category'],
    select: { category: true },
    orderBy: { category: 'asc' },
  });
  return rows.map((row) => row.category as string);
}

/** Um item do catálogo do tenant (null = não existe ou não é dele). */
export async function getService(tenantId: string, serviceId: string): Promise<ServiceView | null> {
  const row = await prisma.service.findFirst({
    where: { id: serviceId, tenantId },
    select: SERVICE_VIEW_SELECT,
  });
  return row ? toServiceView(row) : null;
}

/** Cadastra um item no catálogo (vai para o fim da ordem). */
export async function createService(tenantId: string, input: ServiceInput): Promise<ServiceView> {
  const error = validateServiceInput(input);
  if (error) throw new ServiceValidationError(error);
  const maxSort = await prisma.service.aggregate({
    where: { tenantId },
    _max: { sortOrder: true },
  });
  const row = await prisma.service.create({
    data: {
      ...serviceWriteData(tenantId, input),
      active: true,
      sortOrder: (maxSort._max.sortOrder ?? 0) + 1,
    },
    select: SERVICE_VIEW_SELECT,
  });
  return toServiceView(row);
}

/** Edita um item do catálogo (escopo tenant; null = não é do tenant). */
export async function updateService(
  tenantId: string,
  serviceId: string,
  input: ServiceInput,
): Promise<ServiceView | null> {
  const error = validateServiceInput(input);
  if (error) throw new ServiceValidationError(error);
  const owned = await prisma.service.findFirst({
    where: { id: serviceId, tenantId },
    select: { id: true },
  });
  if (!owned) return null;
  const { tenantId: _ignored, ...data } = serviceWriteData(tenantId, input);
  const row = await prisma.service.update({
    where: { id: serviceId },
    data,
    select: SERVICE_VIEW_SELECT,
  });
  return toServiceView(row);
}

/** Ativa/desativa um item do catálogo (false = não é do tenant).
 * Desativar tira da oferta da IA/agenda SEM apagar vínculos ou histórico. */
export async function setServiceActive(
  tenantId: string,
  serviceId: string,
  active: boolean,
): Promise<boolean> {
  const updated = await prisma.service.updateMany({
    where: { id: serviceId, tenantId },
    data: { active },
  });
  return updated.count === 1;
}

/** Duplica um item do catálogo: copia os campos (com "(cópia)" no nome),
 * ativo, SEM vínculos de profissional e SEM agendamentos — a empresa
 * decide quem realiza o novo procedimento. */
export async function duplicateService(
  tenantId: string,
  serviceId: string,
): Promise<ServiceView | null> {
  const source = await prisma.service.findFirst({
    where: { id: serviceId, tenantId },
    select: {
      name: true,
      description: true,
      category: true,
      segment: true,
      kind: true,
      modality: true,
      priceCents: true,
      durationMinutes: true,
      gapMinutes: true,
      requirements: true,
      internalNotes: true,
      sortOrder: true,
    },
  });
  if (!source) return null;
  const suffix = ' (cópia)';
  const row = await prisma.service.create({
    data: {
      tenantId,
      name: `${source.name.slice(0, MAX_NAME - suffix.length)}${suffix}`,
      description: source.description,
      category: source.category,
      segment: source.segment,
      kind: source.kind,
      modality: source.modality,
      priceCents: source.priceCents,
      durationMinutes: source.durationMinutes,
      gapMinutes: source.gapMinutes,
      requirements: source.requirements,
      internalNotes: source.internalNotes,
      active: true,
      sortOrder: source.sortOrder + 1,
    },
    select: SERVICE_VIEW_SELECT,
  });
  return toServiceView(row);
}

/** Serviço ATIVO do tenant por nome (match contém, insensível a
 * maiúsculas) — a IA recebe nomes, nunca ids. Agendável (não é produto
 * puro). */
export async function resolveServiceByName(
  tenantId: string,
  name: string,
): Promise<{ id: string; name: string } | null> {
  const row = await prisma.service.findFirst({
    where: {
      tenantId,
      active: true,
      kind: { in: ['SERVICE', 'BOTH'] },
      name: { contains: name, mode: 'insensitive' },
    },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  return row ? { id: row.id, name: row.name } : null;
}
