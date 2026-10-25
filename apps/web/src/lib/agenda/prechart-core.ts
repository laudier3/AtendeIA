// ─── Pré-prontuário automático dos agendamentos da IA (out/2026) ────
// Worker-safe (sem server-only/next/*): importado pelo worker, pelas
// actions do painel e pelo pipeline de agendamento (scheduling-core).
//
// O pré-prontuário nasce SÓ quando o backend confirma o agendamento de
// verdade (CONFIRMED — direto na reserva, ou na transição PENDING→
// CONFIRMED). Idempotente por chave natural (appointmentId @unique):
// replay/retry/duplo evento nunca cria linha duplicada. A IA NUNCA
// confirma a criação — só o backend sabe (o prompt proíbe a IA de
// afirmar que o pré-prontuário existe).
//
// Status:
//   DRAFT          — criado, aguardando dados obrigatórios (missingFields);
//   PENDING_REVIEW — dados completos, aguardando revisão humana;
//   REVIEWED       — revisado (reviewedById/At registram QUEM e quando).
//
// LGPD: o CPF vive SÓ em Contact.document (dígitos, única fonte — nunca
// duplicado no PreChart), só é coletado quando o serviço exige
// (Service.requiresDocument) e a máscara existe apenas na apresentação.
// Nome guardado como snapshot (o contato pode ser desvinculado depois).

import { prisma } from '@smartatende/database';

import {
  PRECHART_MISSING_LABELS,
  type PreChartMissingKey,
  type PreChartStatusKey,
} from '@/lib/agenda/prechart-shared';

// Re-exportados para os consumidores de servidor (a UI, que é client,
// importa direto do shared — nunca daqui, para não levar o Prisma junto).
export type { PreChartMissingKey, PreChartStatusKey };
export { PRECHART_MISSING_LABELS };

/** Estados que comprovam confirmação REAL do agendamento. */
const CONFIRMED_LIKE = ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] as const;

/**
 * Campos obrigatórios pendentes do pré-prontuário, decididos pelo estado
 * PERSISTIDO (contato vinculado, nome, documento do contato × exigência
 * do serviço) — nunca pela conversa.
 */
export function computePreChartMissingFields(input: {
  contactId: string | null;
  clientName: string | null;
  contactDocument: string | null;
  requiresDocument: boolean;
}): PreChartMissingKey[] {
  const missing: PreChartMissingKey[] = [];
  if (!input.contactId) missing.push('contato');
  if (!(input.clientName ?? '').trim()) missing.push('nome');
  if (input.requiresDocument && !input.contactDocument) missing.push('cpf');
  return missing;
}

export type CreatePreChartResult =
  { ok: true; preChartId: string; created: boolean } | { ok: false; error: string };

/**
 * Cria o pré-prontuário do agendamento (idempotente — appointmentId é
 * chave natural). Só aceita agendamento DA IA em estado confirmado de
 * verdade: PENDING/CANCELLED/manual devolvem erro (o chamador não cria
 * nada — o hook roda de novo na transição de confirmação).
 */
export async function createPreChartForAppointment(
  tenantId: string,
  appointmentId: string,
): Promise<CreatePreChartResult> {
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, tenantId },
    select: {
      id: true,
      status: true,
      origin: true,
      contactId: true,
      notes: true,
      serviceId: true,
      professionalId: true,
      contact: { select: { name: true, document: true } },
      service: { select: { requiresDocument: true } },
    },
  });
  if (!appointment) return { ok: false, error: 'agendamento não encontrado' };
  if (appointment.origin !== 'AI')
    return { ok: false, error: 'agendamento manual não gera pré-prontuário' };
  if (appointment.status === 'PENDING')
    return { ok: false, error: 'agendamento pendente de confirmação' };
  if (appointment.status === 'CANCELLED') return { ok: false, error: 'agendamento cancelado' };

  const clientName = (appointment.contact?.name ?? appointment.notes ?? '').trim() || null;
  const missingFields = computePreChartMissingFields({
    contactId: appointment.contactId,
    clientName,
    contactDocument: appointment.contact?.document ?? null,
    requiresDocument: appointment.service?.requiresDocument ?? false,
  });

  const existing = await prisma.preChart.findUnique({
    where: { appointmentId },
    select: { id: true },
  });
  if (existing) return { ok: true, preChartId: existing.id, created: false };

  try {
    const row = await prisma.preChart.create({
      data: {
        tenantId,
        appointmentId,
        contactId: appointment.contactId,
        serviceId: appointment.serviceId,
        professionalId: appointment.professionalId,
        clientName: clientName ?? 'Cliente',
        status: missingFields.length === 0 ? 'PENDING_REVIEW' : 'DRAFT',
        missingFields,
      },
      select: { id: true },
    });
    return { ok: true, preChartId: row.id, created: true };
  } catch (error) {
    // Corrida rara (dois jobs no mesmo agendamento): a chave única segura.
    if ((error as { code?: string }).code !== 'P2002') throw error;
    const raced = await prisma.preChart.findUnique({
      where: { appointmentId },
      select: { id: true },
    });
    if (raced) return { ok: true, preChartId: raced.id, created: false };
    throw error;
  }
}

/**
 * Recalcula os campos pendentes a partir do estado persistido (ex.: CPF
 * acabou de ser salvo no contato) e avança DRAFT → PENDING_REVIEW quando
 * nada mais falta. REVIEWED não regride (revisão é ato humano).
 */
export async function refreshPreChartMissingFields(
  tenantId: string,
  appointmentId: string,
): Promise<boolean> {
  const row = await prisma.preChart.findFirst({
    where: { appointmentId, tenantId },
    select: {
      id: true,
      status: true,
      clientName: true,
      contactId: true,
      contact: { select: { document: true } },
      serviceId: true,
      service: { select: { requiresDocument: true } },
    },
  });
  if (!row) return false;

  const missingFields = computePreChartMissingFields({
    contactId: row.contactId,
    clientName: row.clientName,
    contactDocument: row.contact?.document ?? null,
    requiresDocument: row.service?.requiresDocument ?? false,
  });
  const nextStatus =
    row.status === 'REVIEWED'
      ? 'REVIEWED'
      : missingFields.length === 0
        ? 'PENDING_REVIEW'
        : 'DRAFT';

  await prisma.preChart.update({
    where: { id: row.id },
    data: { missingFields, status: nextStatus },
  });
  return true;
}

/** Revisão humana do pré-prontuário (DRAFT ou PENDING_REVIEW → REVIEWED). */
export async function reviewPreChart(
  tenantId: string,
  appointmentId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = await prisma.preChart.findFirst({
    where: { appointmentId, tenantId },
    select: { id: true, status: true },
  });
  if (!row) return { ok: false, error: 'pré-prontuário não encontrado' };
  if (row.status === 'REVIEWED') return { ok: true }; // idempotente

  await prisma.preChart.update({
    where: { id: row.id },
    data: { status: 'REVIEWED', reviewedById: userId, reviewedAt: new Date() },
  });
  return { ok: true };
}

export type PreChartView = {
  id: string;
  status: PreChartStatusKey;
  clientName: string;
  contact: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    birthDate: Date | null;
    document: string | null;
  } | null;
  service: { id: string; name: string; requiresDocument: boolean } | null;
  professional: { id: string; name: string } | null;
  /** Motivo/observações são do AGENDAMENTO (fonte única, sem duplicar). */
  reason: string | null;
  clientObservations: string | null;
  missingFields: PreChartMissingKey[];
  reviewedAt: Date | null;
  reviewedBy: { id: string; name: string } | null;
  createdAt: Date;
  updatedAt: Date;
};

/** Pré-prontuário do agendamento com os dados do contato/serviço (view). */
export async function getPreChartView(
  tenantId: string,
  appointmentId: string,
): Promise<PreChartView | null> {
  const row = await prisma.preChart.findFirst({
    where: { appointmentId, tenantId },
    select: {
      id: true,
      status: true,
      clientName: true,
      missingFields: true,
      reviewedAt: true,
      createdAt: true,
      updatedAt: true,
      contact: {
        select: { id: true, name: true, phone: true, email: true, birthDate: true, document: true },
      },
      service: { select: { id: true, name: true, requiresDocument: true } },
      professional: { select: { id: true, name: true } },
      reviewedBy: { select: { id: true, name: true } },
      appointment: { select: { clientReason: true, clientObservations: true } },
    },
  });
  if (!row) return null;

  return {
    id: row.id,
    status: row.status,
    clientName: row.clientName,
    contact: row.contact,
    service: row.service,
    professional: row.professional,
    reason: row.appointment.clientReason,
    clientObservations: row.appointment.clientObservations,
    missingFields: (row.missingFields ?? []) as PreChartMissingKey[],
    reviewedAt: row.reviewedAt,
    reviewedBy: row.reviewedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
