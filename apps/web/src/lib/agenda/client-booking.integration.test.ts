/**
 * Área do cliente (link "meu agendamento") no banco REAL com canal
 * MOCKADO: token seguro, remarcar/cancelar pelo cliente com as regras do
 * núcleo, e lista de espera avisada quando um horário é cancelado.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  addDaysToDate,
  bookAppointment,
  cancelAppointment,
  getBrazilDateParts,
  saveAvailabilityWindows,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';
import {
  clientCancelAppointment,
  clientRescheduleAppointment,
  getClientAppointment,
  joinWaitlist,
  notifyWaitlist,
} from '@/lib/agenda/client-booking';
import { createProfessional } from '@/lib/agenda/professionals';

const runId = randomUUID().slice(0, 8);

const sentMessages: { to: string; body: string }[] = [];
const channelStub = vi.hoisted(() => ({
  loadMetaReplyChannel: vi.fn(),
  loadEvolutionReplyChannel: vi.fn(),
}));
vi.mock('@/lib/whatsapp/reply-channel', () => channelStub);

const REAL_TODAY = getBrazilDateParts().date;
const daysUntilMonday = (1 - weekdayOfDate(REAL_TODAY) + 7) % 7 || 7;
const MONDAY = addDaysToDate(REAL_TODAY, daysUntilMonday);
const TUESDAY = addDaysToDate(MONDAY, 1);

let tenantId = '';
let serviceId = '';
let contactId = '';
let professionalId = '';
let token = '';

beforeAll(async () => {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `client-booking-${runId}`, name: 'Clínica Cliente', planId: plan.id },
  });
  tenantId = tenant.id;
  await prisma.subscription.create({
    data: { tenantId, planId: plan.id, status: 'ACTIVE' },
  });
  const contact = await prisma.contact.create({
    data: { tenantId, name: 'Cliente Token', phone: '5511991112222' },
  });
  contactId = contact.id;
  serviceId = (
    await prisma.service.create({
      data: { tenantId, name: 'Consulta', durationMinutes: 30, sortOrder: 1 },
    })
  ).id;
  const professional = await createProfessional(tenantId, {
    name: 'Dra. Token',
    serviceLinks: [{ serviceId }],
  });
  professionalId = professional.id;
  // Grade: segunda E terça 08:00–10:00.
  await saveAvailabilityWindows(tenantId, [
    { dayOfWeek: 1, startMinutes: 480, endMinutes: 600 },
    { dayOfWeek: 2, startMinutes: 480, endMinutes: 600 },
  ]);
  await prisma.whatsAppConnection.create({
    data: {
      tenantId,
      phoneNumberId: `999${runId.slice(0, 9)}`,
      businessAccountId: '9999',
      accessTokenEncrypted: 'fake',
      verifyTokenHash: 'fake',
      status: 'ACTIVE',
    },
  });
  channelStub.loadMetaReplyChannel.mockResolvedValue({
    channel: {
      provider: 'meta' as const,
      tenantId,
      tenantName: tenant.name,
      rateLimitId: `conn-${runId}`,
      send: async (to: string, body: string) => {
        sentMessages.push({ to, body });
        return `wamid-${sentMessages.length}`;
      },
    },
  });
  channelStub.loadEvolutionReplyChannel.mockResolvedValue({ skip: 'skip:not-configured' });
  sentMessages.length = 0;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
});

describe('fluxo do cliente (token seguro)', () => {
  it('reserva gera clientToken aleatório e a visão expõe só o necessário', async () => {
    const result = await bookAppointment(tenantId, {
      date: MONDAY,
      time: '08:30',
      serviceId,
      professionalId,
      contactId,
      clientName: 'Cliente Token',
      origin: 'PUBLIC',
    });
    expect(result.ok).toBe(true);
    const appointment = await prisma.appointment.findUnique({
      where: { id: result.ok ? result.appointmentId : '' },
      select: { clientToken: true },
    });
    expect(appointment?.clientToken).toMatch(/^[0-9a-f]{32}$/);
    token = appointment!.clientToken!;

    const view = await getClientAppointment(token);
    expect(view).not.toBeNull();
    expect(view!.serviceName).toBe('Consulta');
    expect(view!.date).toBe(MONDAY);
    expect(view!.time).toBe('08:30');
    expect(view!.tenantSlug).toBe(`client-booking-${runId}`);
  });

  it('token inexistente → null (sem vazar nada)', async () => {
    expect(await getClientAppointment('f'.repeat(32))).toBeNull();
  });

  it('cliente remarca sozinho (mesmo token) respeitando a grade', async () => {
    const result = await clientRescheduleAppointment(token, TUESDAY, '09:00');
    expect(result).toEqual({ ok: true });
    const view = await getClientAppointment(token);
    expect(view!.date).toBe(TUESDAY);
    expect(view!.time).toBe('09:00');
  });

  it('remarcar para horário ocupado falha com erro honesto', async () => {
    const other = await bookAppointment(tenantId, {
      date: TUESDAY,
      time: '09:30',
      serviceId,
      professionalId,
      contactId,
      origin: 'PUBLIC',
    });
    expect(other.ok).toBe(true);
    const result = await clientRescheduleAppointment(token, TUESDAY, '09:30');
    expect(result).not.toBe('not-found');
    if (result !== 'not-found') expect(result.ok).toBe(false);
  });

  it('cliente cancela sozinho e avisa a lista de espera', async () => {
    // Entra na lista de espera de terça (o cancelamento libera 09:00).
    const waiting = await prisma.contact.create({
      data: { tenantId, name: 'Aguardando Vaga', phone: '5511993334444' },
    });
    await joinWaitlist({ tenantId, contactId: waiting.id, date: TUESDAY, serviceId });

    const result = await clientCancelAppointment(token);
    expect(result).toEqual({ ok: true });

    const cancelled = await prisma.appointment.findUnique({
      where: { clientToken: token },
      select: { status: true },
    });
    expect(cancelled?.status).toBe('CANCELLED');

    // notifyWaitlist é disparado pelo cancelAppointment do núcleo — o
    // mock de canal registra o envio para quem aguardava.
    expect(sentMessages.some((message) => message.to === '5511993334444')).toBe(true);
    expect(sentMessages.some((message) => message.body.includes('Surgiu um horário'))).toBe(true);
    const entry = await prisma.waitlistEntry.findFirst({
      where: { contactId: waiting.id },
    });
    expect(entry?.status).toBe('NOTIFIED');
  });

  it('cancelar de novo / remarcar cancelado → erro claro', async () => {
    const again = await clientCancelAppointment(token);
    expect(again).not.toBe('not-found');
    if (again !== 'not-found') expect(again.ok).toBe(false);

    const reschedule = await clientRescheduleAppointment(token, MONDAY, '08:00');
    expect(reschedule).not.toBe('not-found');
    if (reschedule !== 'not-found') expect(reschedule.ok).toBe(false);
  });
});

describe('lista de espera', () => {
  it('data passada → past; serviço de outro tenant → invalid', async () => {
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    expect(await joinWaitlist({ tenantId, contactId: contact.id, date: '2020-01-01' })).toBe(
      'past',
    );
    expect(
      await joinWaitlist({
        tenantId,
        contactId: contact.id,
        date: MONDAY,
        serviceId: randomUUID(),
      }),
    ).toBe('invalid');
  });

  it('notifyWaitlist sem canal ativo → 0 (nunca lança)', async () => {
    channelStub.loadMetaReplyChannel.mockResolvedValue({ skip: 'skip:not-configured' });
    expect(await notifyWaitlist(tenantId, MONDAY)).toBe(0);
    // Restaura o canal para os testes seguintes (o mock fica global e o
    // import dinâmico do núcleo pode usar outra instância do módulo).
    channelStub.loadMetaReplyChannel.mockResolvedValue({
      channel: {
        provider: 'meta' as const,
        tenantId,
        tenantName: 'Clínica Cliente',
        rateLimitId: `conn-${runId}`,
        send: async (to: string, body: string) => {
          sentMessages.push({ to, body });
          return `wamid-${sentMessages.length}`;
        },
      },
    });
  });

  it('cancelar pelo NÚCLEO (painel/IA) também avisa a lista de espera', async () => {
    const waiting = await prisma.contact.create({
      data: { tenantId, name: 'Segunda Vaga', phone: '5511995556666' },
    });
    await joinWaitlist({ tenantId, contactId: waiting.id, date: MONDAY, serviceId });
    const booked = await bookAppointment(tenantId, {
      date: MONDAY,
      time: '08:00',
      serviceId,
      professionalId,
      contactId,
      origin: 'PANEL',
    });
    expect(booked.ok).toBe(true);
    const before = sentMessages.length;
    if (booked.ok) {
      await cancelAppointment(tenantId, booked.appointmentId, { actorSource: 'Painel' });
    }
    expect(sentMessages.length).toBeGreaterThan(before);
    expect(sentMessages.some((message) => message.to === '5511995556666')).toBe(true);
  });
});
