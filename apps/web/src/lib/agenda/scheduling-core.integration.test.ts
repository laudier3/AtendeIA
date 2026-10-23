/**
 * Agenda ponta a ponta no banco REAL (Fase 6): grade semanal (janelas
 * substituídas por inteiro), slots livres menos agendamentos, reserva
 * com proteção de corrida (P2002 → 'esse horário acabou de ser
 * ocupado'), cancelamento que libera o slot E apaga a notificação do
 * sino, e datas/horários passados recusados. `now` injetado mantém os
 * testes determinísticos (o container roda em UTC; hoje = Brasília).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import {
  addDaysToDate,
  bookAppointment,
  cancelAppointment,
  getAvailableSlots,
  getAvailabilityWindows,
  getBrazilDateParts,
  getNextAvailableSlots,
  getUpcomingAppointments,
  saveAvailabilityWindows,
} from '@/lib/agenda/scheduling-core';

const runId = randomUUID().slice(0, 8);

// "Agora" fixo: sábado 2026-01-10, 12:00 BRT (15:00 UTC).
const NOW = new Date('2026-01-10T15:00:00Z');
const SATURDAY = '2026-01-10';
const MONDAY = '2026-01-12';

// Sábado 13:00–15:00 e segunda 08:00–10:00; domingo sem atendimento.
const WINDOWS = [
  { dayOfWeek: 6, startMinutes: 780, endMinutes: 900 },
  { dayOfWeek: 1, startMinutes: 480, endMinutes: 600 },
];

let tenantId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `agenda-${runId}`, name: 'Agenda Teste', planId: starter.id },
  });
  tenantId = tenant.id;
  await saveAvailabilityWindows(tenantId, WINDOWS);
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } }); // cascade limpa tudo
  await prisma.$disconnect();
});

describe('grade semanal (janelas)', () => {
  it('salva e lê ordenadas por dia/hora; salvar de novo SUBSTITUI a grade', async () => {
    const first = await getAvailabilityWindows(tenantId);
    expect(first).toEqual([
      { dayOfWeek: 1, startMinutes: 480, endMinutes: 600 },
      { dayOfWeek: 6, startMinutes: 780, endMinutes: 900 },
    ]);

    await saveAvailabilityWindows(tenantId, [{ dayOfWeek: 0, startMinutes: 480, endMinutes: 540 }]);
    const replaced = await getAvailabilityWindows(tenantId);
    expect(replaced).toEqual([{ dayOfWeek: 0, startMinutes: 480, endMinutes: 540 }]);

    await saveAvailabilityWindows(tenantId, WINDOWS); // grade original de volta
  });
});

describe('slots livres', () => {
  it('sábado: janela 13:00–15:00 vira 4 slots (12:00 BRT já passou)', async () => {
    expect(await getAvailableSlots(tenantId, SATURDAY, { now: NOW })).toEqual([
      '13:00',
      '13:30',
      '14:00',
      '14:30',
    ]);
  });

  it('domingo sem janela → vazio; data passada → vazio', async () => {
    expect(await getAvailableSlots(tenantId, '2026-01-11', { now: NOW })).toEqual([]);
    expect(await getAvailableSlots(tenantId, '2026-01-09', { now: NOW })).toEqual([]);
  });

  it('agendamento remove o slot dos livres', async () => {
    const booked = await bookAppointment(tenantId, { date: SATURDAY, time: '14:00' }, NOW);
    expect(booked.ok).toBe(true);

    const free = await getAvailableSlots(tenantId, SATURDAY, { now: NOW });
    expect(free).toEqual(['13:00', '13:30', '14:30']);
  });

  it('getNextAvailableSlots agrupa por data com dia da semana (dias sem vaga somem)', async () => {
    const days = await getNextAvailableSlots(tenantId, 3, { now: NOW });
    expect(days).toEqual([
      { data: SATURDAY, dia_semana: 'sábado', horarios: ['13:00', '13:30', '14:30'] },
      { data: MONDAY, dia_semana: 'segunda-feira', horarios: ['08:00', '08:30', '09:00', '09:30'] },
    ]);
  });
});

describe('bookAppointment', () => {
  it('sucesso: cria Appointment + Notification no sino + audit appointment.booked', async () => {
    const result = await bookAppointment(
      tenantId,
      { date: SATURDAY, time: '13:00', clientName: 'Ana' },
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      appointmentId: expect.any(String),
      date: SATURDAY,
      time: '13:00',
    });
    if (!result.ok) throw new Error('esperado ok');

    const appointment = await prisma.appointment.findUniqueOrThrow({
      where: { id: result.appointmentId },
    });
    expect(appointment.startMinutes).toBe(780);
    expect(appointment.notes).toBe('Ana');

    const notification = await prisma.notification.findFirstOrThrow({
      where: { appointmentId: result.appointmentId },
    });
    expect(notification.kind).toBe('APPOINTMENT_BOOKED');
    expect(notification.title).toBe('Agendamento confirmado');
    expect(notification.body).toContain('Ana');
    expect(notification.body).toContain('10/01/2026');
    expect(notification.body).toContain('13:00');
    expect(notification.link).toBe('/painel/agenda');
    expect(notification.readAt).toBeNull();

    const audit = await prisma.auditLog.findMany({
      where: { tenantId, action: 'appointment.booked' },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    expect(audit[0]?.metadata).toEqual({ appointmentId: result.appointmentId, source: 'panel' });
  });

  it('double-booking no MESMO slot → recusa com mensagem clara', async () => {
    const first = await bookAppointment(tenantId, { date: SATURDAY, time: '14:30' }, NOW);
    const second = await bookAppointment(tenantId, { date: SATURDAY, time: '14:30' }, NOW);
    expect(first.ok).toBe(true);
    // Sequencial: a pré-checagem vê o primeiro JÁ gravado (a mensagem de
    // "corrida" fica para o caso simultâneo — coberto em outro teste).
    expect(second).toEqual({ ok: false, error: 'esse horário não está disponível' });

    const count = await prisma.appointment.count({
      where: { tenantId, date: SATURDAY, startMinutes: 870 },
    });
    expect(count).toBe(1);
  });

  it('horário fora das janelas → recusado', async () => {
    const result = await bookAppointment(tenantId, { date: MONDAY, time: '22:00' }, NOW);
    expect(result).toEqual({
      ok: false,
      error: 'horário fora do horário de atendimento da empresa',
    });
  });

  it('data passada e horário já passado hoje → recusados (fuso de Brasília)', async () => {
    expect(await bookAppointment(tenantId, { date: '2026-01-09', time: '13:00' }, NOW)).toEqual({
      ok: false,
      error: 'essa data já passou',
    });
    // 08:00 BRT de hoje (12:00 BRT agora) → já passou
    expect(await bookAppointment(tenantId, { date: SATURDAY, time: '08:00' }, NOW)).toEqual({
      ok: false,
      error: 'esse horário já passou hoje',
    });
  });
});

describe('cancelAppointment', () => {
  it('cancela: slot volta aos livres, Notification some, audit appointment.cancel', async () => {
    const booked = await bookAppointment(tenantId, { date: MONDAY, time: '08:00' }, NOW);
    if (!booked.ok) throw new Error('esperado ok');

    expect(await cancelAppointment(tenantId, booked.appointmentId)).toBe(true);

    expect(await getAvailableSlots(tenantId, MONDAY, { now: NOW })).toEqual([
      '08:00',
      '08:30',
      '09:00',
      '09:30',
    ]);
    expect(
      await prisma.notification.count({ where: { appointmentId: booked.appointmentId } }),
    ).toBe(0);
    const cancels = await prisma.auditLog.findMany({
      where: { tenantId, action: 'appointment.cancel' },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    expect(cancels[0]?.metadata).toEqual({ appointmentId: booked.appointmentId });

    // Cancelar de novo (ou de outro tenant) → false, sem efeito.
    expect(await cancelAppointment(tenantId, booked.appointmentId)).toBe(false);
  });
});

describe('getUpcomingAppointments (hoje real)', () => {
  it('lista só a partir de hoje, com contato/serviço resolvidos', async () => {
    const today = getBrazilDateParts();
    const futureDate = addDaysToDate(today.date, 10);

    const contact = await prisma.contact.create({
      data: { tenantId, name: 'Cliente Agenda', phone: `5511${parseInt(runId.slice(0, 8), 16)}` },
    });
    const service = await prisma.service.create({
      data: { tenantId, name: 'Consulta', priceCents: 10000 },
    });

    const future = await prisma.appointment.create({
      data: {
        tenantId,
        date: futureDate,
        startMinutes: 600,
        contactId: contact.id,
        serviceId: service.id,
      },
    });
    const past = await prisma.appointment.create({
      data: { tenantId, date: addDaysToDate(today.date, -1), startMinutes: 600 },
    });

    const upcoming = await getUpcomingAppointments(tenantId);
    const futureView = upcoming.find((row) => row.id === future.id);
    expect(futureView).toEqual({
      id: future.id,
      date: futureDate,
      startMinutes: 600,
      durationMinutes: 30,
      status: 'CONFIRMED',
      origin: 'PANEL',
      contactName: 'Cliente Agenda',
      contactPhone: contact.phone,
      serviceName: 'Consulta',
      professionalName: null,
      notes: null,
      clientPhone: null,
    });
    expect(upcoming.some((row) => row.id === past.id)).toBe(false);
  });
});
