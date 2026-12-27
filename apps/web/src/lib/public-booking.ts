import { prisma } from '@smartatende/database';

import {
  bookAppointment,
  explainNoSlots,
  getAvailableSlots,
  readAgendaSettings,
} from '@/lib/agenda/scheduling-core';
import { ACTIVE_SUBSCRIPTION_STATUSES } from '@/lib/subscription-core';

/**
 * Link público de agendamento (/agendar/[slug]).
 *
 * Regras:
 * - Slugs SÃO públicos (bio do Instagram, Google, QR) — o conteúdo exposto
 *   é só o mínimo: nome da empresa, serviços, profissionais e horários.
 * - Sem assinatura ativa (ACTIVE/PAST_DUE/TRIALING) a página mostra
 *   "agenda indisponível" e NÃO aceita reserva — o dono reativa nos Planos.
 * - Reserva via POST validada com rate limit por IP + honeypot na action
 *   da rota; telefone BR inválido NUNCA é aceito.
 * - Tudo reutiliza o núcleo de agendamento (slots, bloqueios, antecedência,
 *   corrida de reserva) — nenhuma regra duplicada aqui.
 */

export type PublicBookingInfo = {
  slug: string;
  name: string;
  acceptsBookings: boolean;
  unavailableReason: string | null;
  services: {
    id: string;
    name: string;
    description: string | null;
    priceCents: number | null;
    durationMinutes: number | null;
    modality: string;
  }[];
  professionals: { id: string; name: string; role: string | null }[];
  settings: {
    minLeadMinutes: number;
    maxDaysAhead: number;
    requireClientConfirmation: boolean;
  };
};

/** Info pública da página de agendamento de um slug. null = slug inexistente. */
export async function getPublicBookingInfo(slug: string): Promise<PublicBookingInfo | null> {
  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      name: true,
      subscription: { select: { status: true } },
    },
  });
  if (!tenant) return null;

  const subscriptionActive =
    tenant.subscription !== null &&
    ACTIVE_SUBSCRIPTION_STATUSES.includes(tenant.subscription.status);
  if (!subscriptionActive) {
    return {
      slug,
      name: tenant.name,
      acceptsBookings: false,
      unavailableReason:
        'A agenda desta empresa está pausada no momento. Tente de novo mais tarde ou fale direto no WhatsApp dela.',
      services: [],
      professionals: [],
      settings: { minLeadMinutes: 0, maxDaysAhead: 0, requireClientConfirmation: false },
    };
  }

  const [services, professionals, settings] = await Promise.all([
    prisma.service.findMany({
      where: { tenantId: tenant.id, active: true, kind: { in: ['SERVICE', 'BOTH'] } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        description: true,
        priceCents: true,
        durationMinutes: true,
        modality: true,
      },
    }),
    prisma.professional.findMany({
      where: { tenantId: tenant.id, active: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, role: true },
    }),
    readAgendaSettings(tenant.id),
  ]);

  return {
    slug,
    name: tenant.name,
    acceptsBookings: true,
    unavailableReason: null,
    services: services.map((service) => ({
      ...service,
      modality: service.modality,
    })),
    professionals,
    settings: {
      minLeadMinutes: settings.minLeadMinutes,
      maxDaysAhead: settings.maxDaysAhead,
      requireClientConfirmation: settings.requireClientConfirmation,
    },
  };
}

/** Horários livres públicos de uma data, com o motivo quando vazio. */
export async function publicSlots(
  slug: string,
  date: string,
  opts: { serviceId?: string; professionalId?: string } = {},
): Promise<{ slots: string[]; reasons: string[] } | 'not-found' | 'unavailable'> {
  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: { id: true, subscription: { select: { status: true } } },
  });
  if (!tenant) return 'not-found';
  if (
    tenant.subscription === null ||
    !ACTIVE_SUBSCRIPTION_STATUSES.includes(tenant.subscription.status)
  ) {
    return 'unavailable';
  }

  const slots = await getAvailableSlots(tenant.id, date, {
    ...(opts.serviceId ? { serviceId: opts.serviceId } : {}),
    ...(opts.professionalId ? { professionalId: opts.professionalId } : {}),
  });
  const reasons = slots.length === 0 ? await explainNoSlots(tenant.id, date, opts) : [];
  return { slots, reasons };
}

export type PublicBookingInput = {
  name: string;
  phone: string;
  serviceId: string;
  professionalId?: string;
  date: string;
  time: string;
};

export type PublicBookingOutcome =
  | {
      ok: true;
      appointment: {
        date: string;
        time: string;
        serviceName: string;
        professionalName: string | null;
        /** Token do link "meu agendamento" (remarcar/cancelar sozinho). */
        clientToken: string;
      };
    }
  | { ok: false; error: string }
  | 'not-found'
  | 'unavailable';

/** Reserva pelo link público. Telefone BR inválido é recusado com mensagem
 * clara — nunca aceita dado malformado em silêncio. */
export async function createPublicAppointment(
  slug: string,
  input: PublicBookingInput,
  now?: Date,
): Promise<PublicBookingOutcome> {
  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      subscription: { select: { status: true } },
    },
  });
  if (!tenant) return 'not-found';
  if (
    tenant.subscription === null ||
    !ACTIVE_SUBSCRIPTION_STATUSES.includes(tenant.subscription.status)
  ) {
    return 'unavailable';
  }

  // Telefone: BR (10-11 dígitos) obrigatório — vira 55+DDD+número (formato
  // do banco). Qualquer outra coisa é erro com mensagem clara.
  const phoneDigits = input.phone.replace(/\D/g, '');
  if (!/^\d{10,11}$/.test(phoneDigits)) {
    return {
      ok: false,
      error: 'Informe um WhatsApp válido com DDD, por exemplo (11) 99999-8888.',
    };
  }
  const normalizedPhone = `55${phoneDigits}`;

  // Serviço do tenant, ativo e agendável (nunca produto).
  const service = await prisma.service.findFirst({
    where: {
      id: input.serviceId,
      tenantId: tenant.id,
      active: true,
      kind: { in: ['SERVICE', 'BOTH'] },
    },
    select: { id: true, name: true },
  });
  if (!service) {
    return { ok: false, error: 'Escolha um serviço válido para agendar.' };
  }

  // Contato: reaproveita por telefone; senão cria (fonte MANUAL, tipo LEAD).
  let contactId: string | null = null;
  const existing = await prisma.contact.findFirst({
    where: { tenantId: tenant.id, phone: normalizedPhone },
    select: { id: true },
  });
  if (existing) {
    contactId = existing.id;
  } else {
    const created = await prisma.contact.create({
      data: {
        tenantId: tenant.id,
        name: input.name.trim(),
        phone: normalizedPhone,
        type: 'LEAD',
        source: 'MANUAL',
      },
      select: { id: true },
    });
    contactId = created.id;
  }

  const result = await bookAppointment(
    tenant.id,
    {
      date: input.date,
      time: input.time,
      serviceId: input.serviceId,
      ...(input.professionalId ? { professionalId: input.professionalId } : {}),
      contactId,
      clientName: input.name.trim(),
      clientPhone: normalizedPhone,
      serviceName: service.name,
      origin: 'PUBLIC',
    },
    now,
  );
  if (!result.ok) return { ok: false, error: result.error };

  const clientToken = (
    await prisma.appointment.findUnique({
      where: { id: result.appointmentId },
      select: { clientToken: true },
    })
  )?.clientToken;
  if (!clientToken) {
    // Nunca deveria acontecer (o núcleo sempre gera) — falha-fechada:
    // devolve erro genérico em vez de confirmar sem o link do cliente.
    return { ok: false, error: 'Não foi possível concluir. Tente de novo em instantes.' };
  }

  const professionalName = input.professionalId
    ? ((
        await prisma.professional.findFirst({
          where: { id: input.professionalId, tenantId: tenant.id },
          select: { name: true },
        })
      )?.name ?? null)
    : null;

  return {
    ok: true,
    appointment: {
      date: input.date,
      time: input.time,
      serviceName: service.name,
      professionalName,
      clientToken,
    },
  };
}
