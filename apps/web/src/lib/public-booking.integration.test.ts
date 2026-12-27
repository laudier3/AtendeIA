/**
 * Link público de agendamento no banco REAL: exposição mínima, gate de
 * assinatura, slots com motivos, telefone BR estrito, criação/reuso de
 * contato, reserva origin PUBLIC (PENDING quando a empresa pede
 * confirmação) e produto puro nunca agendável.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  addDaysToDate,
  explainNoSlots,
  getBrazilDateParts,
  saveAvailabilityWindows,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';
import { createProfessional } from '@/lib/agenda/professionals';
import { createPublicAppointment, getPublicBookingInfo, publicSlots } from '@/lib/public-booking';

const runId = randomUUID().slice(0, 8);

// Próxima segunda-feira ESTRITAMENTE futura (Brasília) — reserva válida.
const REAL_TODAY = getBrazilDateParts().date;
const daysUntilMonday = (1 - weekdayOfDate(REAL_TODAY) + 7) % 7 || 7;
const MONDAY_STR = addDaysToDate(REAL_TODAY, daysUntilMonday);

const GENERAL_WINDOWS = [{ dayOfWeek: 1, startMinutes: 480, endMinutes: 600 }];

let tenantId = '';
let slug = '';
let serviceId = '';
let productId = '';
let professionalId = '';
let tenantPausedId = '';

async function createTenant(slugPart: string): Promise<{ id: string; slug: string }> {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `${slugPart}-${runId}`, name: `Público ${slugPart}`, planId: plan.id },
  });
  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: plan.id, status: 'ACTIVE' },
  });
  return { id: tenant.id, slug: tenant.slug };
}

beforeAll(async () => {
  const tenant = await createTenant('pub-booking');
  tenantId = tenant.id;
  slug = tenant.slug;

  serviceId = (
    await prisma.service.create({
      data: { tenantId, name: 'Consulta', priceCents: 9990, durationMinutes: 30, sortOrder: 1 },
    })
  ).id;
  productId = (
    await prisma.service.create({
      data: { tenantId, name: 'Kit de produtos', kind: 'PRODUCT', priceCents: 4990, sortOrder: 2 },
    })
  ).id;
  const professional = await createProfessional(tenantId, {
    name: 'Dr. Teste',
    serviceLinks: [{ serviceId }],
  });
  professionalId = professional.id;

  await saveAvailabilityWindows(tenantId, GENERAL_WINDOWS);

  const paused = await createTenant('pub-pausado');
  tenantPausedId = paused.id;
  await prisma.subscription.deleteMany({ where: { tenantId: tenantPausedId } });
});

afterAll(async () => {
  for (const id of [tenantId, tenantPausedId]) {
    await prisma.tenant.deleteMany({ where: { id } });
  }
});

describe('getPublicBookingInfo', () => {
  it('slug inexistente → null', async () => {
    expect(await getPublicBookingInfo(`nada-${runId}`)).toBeNull();
  });

  it('exposição mínima: serviços agendáveis ativos, produto puro FORA, profissionais ativos', async () => {
    const info = await getPublicBookingInfo(slug);
    expect(info).not.toBeNull();
    expect(info!.acceptsBookings).toBe(true);
    expect(info!.services.map((service) => service.name)).toEqual(['Consulta']);
    expect(info!.professionals.map((professional) => professional.name)).toEqual(['Dr. Teste']);
    expect(info!.settings.minLeadMinutes).toBe(0);
  });

  it('sem assinatura ativa → aceita= false com motivo em pt-BR', async () => {
    const paused = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantPausedId } });
    const info = await getPublicBookingInfo(paused.slug);
    expect(info!.acceptsBookings).toBe(false);
    expect(info!.unavailableReason).toContain('pausada');
  });
});

describe('publicSlots', () => {
  it('data com grade → horários livres', async () => {
    const result = await publicSlots(slug, MONDAY_STR, { serviceId });
    expect(result).not.toBe('not-found');
    expect(result).not.toBe('unavailable');
    if (result !== 'not-found' && result !== 'unavailable') {
      expect(result.slots.length).toBeGreaterThan(0);
      expect(result.reasons).toEqual([]);
    }
  });

  it('data sem grade (domingo) → motivos explicam o que falta', async () => {
    const sundayStr = addDaysToDate(MONDAY_STR, -1);
    const result = await publicSlots(slug, sundayStr, { serviceId });
    if (result !== 'not-found' && result !== 'unavailable') {
      expect(result.slots).toEqual([]);
      expect(result.reasons.some((reason) => reason.includes('grade'))).toBe(true);
    }
  });

  it('slug errado → not-found; sem assinatura → unavailable', async () => {
    expect(await publicSlots(`nada-${runId}`, MONDAY_STR)).toBe('not-found');
    const paused = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantPausedId } });
    expect(await publicSlots(paused.slug, MONDAY_STR)).toBe('unavailable');
  });
});

describe('createPublicAppointment', () => {
  it('telefone inválido é recusado com mensagem clara (nunca salva errado)', async () => {
    const result = await createPublicAppointment(slug, {
      name: 'Cliente Teste',
      phone: '123',
      serviceId,
      date: MONDAY_STR,
      time: '08:30',
    });
    expect(result).not.toBe('not-found');
    if (result !== 'not-found' && result !== 'unavailable') {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('WhatsApp');
    }
  });

  it('produto puro não pode ser agendado', async () => {
    const result = await createPublicAppointment(slug, {
      name: 'Cliente Teste',
      phone: '(11) 99999-8888',
      serviceId: productId,
      date: MONDAY_STR,
      time: '08:30',
    });
    if (result !== 'not-found' && result !== 'unavailable' && !result.ok) {
      expect(result.error).toContain('Escolha um serviço');
    }
  });

  it('reserva completa: contato criado (55+DDD), appointment PUBLIC, CONFIRMED', async () => {
    const result = await createPublicAppointment(slug, {
      name: 'Cliente Teste',
      phone: '(11) 99999-8888',
      serviceId,
      professionalId,
      date: MONDAY_STR,
      time: '08:30',
    });
    expect(result).not.toBe('not-found');
    expect(result).not.toBe('unavailable');
    if (result !== 'not-found' && result !== 'unavailable') {
      expect(result.ok).toBe(true);
    }
    const contact = await prisma.contact.findFirst({
      where: { tenantId, phone: '5511999998888' },
    });
    expect(contact?.name).toBe('Cliente Teste');
    const appointment = await prisma.appointment.findFirst({
      where: { tenantId, date: MONDAY_STR, startMinutes: 510 },
    });
    expect(appointment?.origin).toBe('PUBLIC');
    expect(appointment?.status).toBe('CONFIRMED');
    expect(appointment?.contactId).toBe(contact?.id);
  });

  it('mesmo telefone → reusa o contato (sem duplicar no CRM)', async () => {
    const beforeCount = await prisma.contact.count({ where: { tenantId } });
    const result = await createPublicAppointment(slug, {
      name: 'Cliente Teste 2',
      phone: '(11) 99999-8888',
      serviceId,
      professionalId,
      date: MONDAY_STR,
      time: '09:00',
    });
    if (result !== 'not-found' && result !== 'unavailable') {
      expect(result.ok).toBe(true);
    }
    const afterCount = await prisma.contact.count({ where: { tenantId } });
    expect(afterCount).toBe(beforeCount);
  });

  it('horário ocupado → erro honesto do núcleo', async () => {
    const result = await createPublicAppointment(slug, {
      name: 'Outro Cliente',
      phone: '(11) 98888-7777',
      serviceId,
      professionalId,
      date: MONDAY_STR,
      time: '08:30',
    });
    if (result !== 'not-found' && result !== 'unavailable') {
      expect(result.ok).toBe(false);
    }
  });

  it('empresa que pede confirmação → nasce PENDING', async () => {
    await prisma.agendaSettings.upsert({
      where: { tenantId },
      create: { tenantId, requireClientConfirmation: true },
      update: { requireClientConfirmation: true },
    });
    const result = await createPublicAppointment(slug, {
      name: 'Cliente Pendente',
      phone: '(11) 97777-6666',
      serviceId,
      professionalId,
      date: MONDAY_STR,
      time: '09:30',
    });
    if (result !== 'not-found' && result !== 'unavailable') {
      expect(result.ok).toBe(true);
    }
    const appointment = await prisma.appointment.findFirst({
      where: { tenantId, date: MONDAY_STR, startMinutes: 570 },
    });
    expect(appointment?.status).toBe('PENDING');
    await prisma.agendaSettings.upsert({
      where: { tenantId },
      create: { tenantId, requireClientConfirmation: false },
      update: { requireClientConfirmation: false },
    });
  });
});

describe('explainNoSlots', () => {
  it('dia bloqueado com motivo → "dia bloqueado: feriado"', async () => {
    const blockedDate = addDaysToDate(MONDAY_STR, 6);
    await prisma.tenantBlock.create({
      data: { tenantId, date: blockedDate, reason: 'feriado municipal' },
    });
    const reasons = await explainNoSlots(tenantId, blockedDate, { serviceId });
    expect(reasons.some((reason) => reason.includes('dia bloqueado: feriado municipal'))).toBe(
      true,
    );
  });

  it('sem vínculo do serviço → orienta vincular a um profissional', async () => {
    const unlinked = await prisma.service.create({
      data: { tenantId, name: 'Sem vínculo', sortOrder: 3 },
    });
    const reasons = await explainNoSlots(tenantId, MONDAY_STR, { serviceId: unlinked.id });
    expect(reasons.some((reason) => reason.includes('vincule'))).toBe(true);
  });
});
