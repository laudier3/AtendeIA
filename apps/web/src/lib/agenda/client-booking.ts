import { prisma } from '@smartatende/database';

import {
  cancelAppointment,
  getBrazilDateParts,
  minutesToTimeLabel,
  readAgendaSettings,
  rescheduleAppointment,
} from '@/lib/agenda/scheduling-core';
import { loadTenantChannels } from '@/lib/agenda/reminders';
import { isWhatsAppOptedOut, normalizePhoneDigits } from '@/lib/whatsapp/marketing-opt-out';

/**
 * Área do cliente (link "meu agendamento"): o cliente remarca e cancela
 * SOZINHO pelo link seguro (token aleatório) e a lista de espera avisa
 * quem aguardava quando um horário é cancelado. Tudo reutiliza o núcleo
 * (antecedência mínima, horizonte, corrida de slot) — nenhuma regra
 * duplicada. Worker-safe: sem server-only/next.
 */

export type ClientAppointmentView = {
  token: string;
  tenantName: string;
  tenantSlug: string;
  serviceName: string | null;
  serviceId: string | null;
  professionalName: string | null;
  professionalId: string | null;
  date: string;
  time: string;
  status: string;
  /** A empresa confirma agendamentos antes? (exibido na tela do cliente). */
  requiresConfirmation: boolean;
};

/** Agendamento pelo token do cliente. null = token inexistente. */
export async function getClientAppointment(token: string): Promise<ClientAppointmentView | null> {
  const appointment = await prisma.appointment.findUnique({
    where: { clientToken: token },
    select: {
      tenantId: true,
      date: true,
      startMinutes: true,
      status: true,
      serviceId: true,
      professionalId: true,
      service: { select: { name: true } },
      professional: { select: { name: true } },
      tenant: { select: { name: true, slug: true } },
    },
  });
  if (!appointment) return null;
  const settings = await readAgendaSettings(appointment.tenantId);
  return {
    token,
    tenantName: appointment.tenant.name,
    tenantSlug: appointment.tenant.slug,
    serviceName: appointment.service?.name ?? null,
    serviceId: appointment.serviceId,
    professionalName: appointment.professional?.name ?? null,
    professionalId: appointment.professionalId,
    date: appointment.date,
    time: minutesToTimeLabel(appointment.startMinutes),
    status: appointment.status,
    requiresConfirmation: settings.requireClientConfirmation,
  };
}

export type ClientActionOutcome = { ok: true } | { ok: false; error: string } | 'not-found';

/** Cancela pelo token do cliente. A lista de espera é avisada logo depois
 * (best-effort — falha nunca desfaz o cancelamento). */
export async function clientCancelAppointment(
  token: string,
  _now?: Date,
): Promise<ClientActionOutcome> {
  const appointment = await prisma.appointment.findUnique({
    where: { clientToken: token },
    select: {
      id: true,
      tenantId: true,
      date: true,
      serviceId: true,
      professionalId: true,
      status: true,
    },
  });
  if (!appointment) return 'not-found';
  if (appointment.status === 'CANCELLED') {
    return { ok: false, error: 'Este agendamento já foi cancelado.' };
  }
  if (appointment.status === 'COMPLETED' || appointment.status === 'NO_SHOW') {
    return { ok: false, error: 'Este atendimento já aconteceu e não pode ser cancelado.' };
  }

  const cancelled = await cancelAppointment(appointment.tenantId, appointment.id, {
    actorSource: 'Cliente',
  });
  if (!cancelled) return { ok: false, error: 'Não foi possível cancelar. Tente de novo.' };

  try {
    await notifyWaitlist(
      appointment.tenantId,
      appointment.date,
      appointment.serviceId ?? undefined,
    );
  } catch (error) {
    console.warn('[agenda] falha ao avisar lista de espera:', error);
  }
  return { ok: true };
}

/** Remarca pelo token do cliente (mesmas regras do núcleo). */
export async function clientRescheduleAppointment(
  token: string,
  newDate: string,
  newTime: string,
  now?: Date,
): Promise<ClientActionOutcome> {
  const appointment = await prisma.appointment.findUnique({
    where: { clientToken: token },
    select: { id: true, tenantId: true, status: true },
  });
  if (!appointment) return 'not-found';
  if (appointment.status === 'CANCELLED') {
    return { ok: false, error: 'Este agendamento foi cancelado e não pode ser remarcado.' };
  }
  if (appointment.status === 'COMPLETED' || appointment.status === 'NO_SHOW') {
    return { ok: false, error: 'Este atendimento já aconteceu e não pode ser remarcado.' };
  }

  const result = await rescheduleAppointment(
    appointment.tenantId,
    appointment.id,
    newDate,
    newTime,
    { actorSource: 'Cliente' },
    now,
  );
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true };
}

/** Entra na lista de espera de uma data (idempotente por contato+data+
 * serviço — reentrar volta para WAITING). */
export async function joinWaitlist(input: {
  tenantId: string;
  contactId: string;
  date: string;
  serviceId?: string;
  professionalId?: string;
}): Promise<'ok' | 'past' | 'invalid'> {
  if (input.date < getBrazilDateParts().date) return 'past';

  // Serviço/profissional precisam ser do tenant (anti-IDOR).
  if (input.serviceId) {
    const service = await prisma.service.findFirst({
      where: { id: input.serviceId, tenantId: input.tenantId, active: true },
      select: { id: true },
    });
    if (!service) return 'invalid';
  }
  if (input.professionalId) {
    const professional = await prisma.professional.findFirst({
      where: { id: input.professionalId, tenantId: input.tenantId, active: true },
      select: { id: true },
    });
    if (!professional) return 'invalid';
  }

  const existing = await prisma.waitlistEntry.findFirst({
    where: {
      contactId: input.contactId,
      date: input.date,
      serviceId: input.serviceId ?? null,
    },
    select: { id: true },
  });
  if (existing) {
    await prisma.waitlistEntry.update({
      where: { id: existing.id },
      data: { status: 'WAITING', notifiedAt: null },
    });
  } else {
    await prisma.waitlistEntry.create({
      data: {
        tenantId: input.tenantId,
        contactId: input.contactId,
        date: input.date,
        ...(input.serviceId ? { serviceId: input.serviceId } : {}),
        ...(input.professionalId ? { professionalId: input.professionalId } : {}),
      },
    });
  }
  return 'ok';
}

/** Avisa quem aguardava a data do cancelamento (uma vez cada; corrida
 * protegida pelo updateMany condicional WAITING → NOTIFIED). */
export async function notifyWaitlist(
  tenantId: string,
  date: string,
  serviceId?: string,
): Promise<number> {
  const entries = await prisma.waitlistEntry.findMany({
    where: {
      tenantId,
      date,
      status: 'WAITING',
      ...(serviceId ? { serviceId } : {}),
    },
    select: {
      id: true,
      contact: { select: { name: true, phone: true } },
      tenant: { select: { slug: true, name: true } },
    },
  });
  if (entries.length === 0) return 0;

  const channels = await loadTenantChannels(tenantId);
  const channel = channels[0];
  if (!channel) return 0;

  let sent = 0;
  for (const entry of entries) {
    const phone = entry.contact?.phone ? normalizePhoneDigits(entry.contact.phone) : '';
    if (!/^55\d{10,11}$/.test(phone)) continue;
    if (await isWhatsAppOptedOut(tenantId, phone)) continue;
    try {
      const link = `https://smartatende.com/agendar/${entry.tenant.slug}`;
      const text = `Boa notícia${entry.contact?.name?.trim() ? `, ${entry.contact.name.trim()}` : ''}! Surgiu um horário em ${entry.tenant.name} para ${dateLabelBr(date)}. Garanta o seu por aqui: ${link}`;
      await channel.send(phone, text);
      await prisma.waitlistEntry.updateMany({
        where: { id: entry.id, status: 'WAITING' },
        data: { status: 'NOTIFIED', notifiedAt: new Date() },
      });
      sent += 1;
    } catch (error) {
      console.warn('[agenda] falha ao avisar lista de espera:', error);
    }
  }
  return sent;
}

/** 'YYYY-MM-DD' → '12/01/2026' (Brasília, sem fuso errado). */
function dateLabelBr(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}
