/**
 * Vínculo hora→funcionário (agendamento manual): banco REAL, sem rede.
 * getAvailableSlotsWithProfessionals une os slots de cada profissional
 * ATIVO (grade própria com fallback geral + bloqueios + ocupação) e lista
 * QUEM atende em cada hora — o formulário do painel usa isso para
 * vincular a hora escolhida ao funcionário disponível. Aqui se prova:
 * união por hora, bloqueio individual, ocupação geral para todos, filtro
 * de serviço (mesma regra de bookAppointment) e isolamento de tenant.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import {
  getAvailableSlotsWithProfessionals,
  weekdayOfDate,
  type SlotWithProfessionals,
} from '@/lib/agenda/scheduling-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

let tenantA = '';
let tenantB = '';
let tenantC = '';
let serviceConsultaId = '';

// 2030-01-07 é segunda-feira (0=domingo … 1=segunda) — data futura fixa.
const MONDAY = '2030-01-07';

function namesOf(slot: SlotWithProfessionals | undefined): string[] {
  return (slot?.professionals ?? []).map((professional) => professional.name);
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const a = await prisma.tenant.create({
    data: { slug: `slots-a-${runId}`, name: 'Slots A', planId: starter.id },
  });
  tenantA = a.id;
  tenantIds.push(a.id);
  const b = await prisma.tenant.create({
    data: { slug: `slots-b-${runId}`, name: 'Slots B', planId: starter.id },
  });
  tenantB = b.id;
  tenantIds.push(b.id);
  const c = await prisma.tenant.create({
    data: { slug: `slots-c-${runId}`, name: 'Slots C', planId: starter.id },
  });
  tenantC = c.id;
  tenantIds.push(c.id);

  // A: Ana 08:00–10:00, Bia 09:00–12:00 (segunda). B: Carla 08:00–09:00.
  const ana = await prisma.professional.create({
    data: { tenantId: tenantA, name: 'Ana', role: 'Dentista' },
  });
  const bia = await prisma.professional.create({
    data: { tenantId: tenantA, name: 'Bia', role: 'Dentista' },
  });
  await prisma.professional.create({
    data: { tenantId: tenantB, name: 'Carla', role: 'Dentista' },
  });

  await prisma.availabilityWindow.createMany({
    data: [
      {
        tenantId: tenantA,
        professionalId: ana.id,
        dayOfWeek: 1,
        startMinutes: 480,
        endMinutes: 600,
      },
      {
        tenantId: tenantA,
        professionalId: bia.id,
        dayOfWeek: 1,
        startMinutes: 540,
        endMinutes: 720,
      },
    ],
  });

  // B: janela da Carla (segunda 08:00–09:00).
  const carla = await prisma.professional.findFirstOrThrow({
    where: { tenantId: tenantB, name: 'Carla' },
  });
  await prisma.availabilityWindow.create({
    data: {
      tenantId: tenantB,
      professionalId: carla.id,
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
    },
  });

  // C: sem profissionais — grade GERAL (professionalId null) segunda 08:00–09:00.
  await prisma.availabilityWindow.create({
    data: {
      tenantId: tenantC,
      professionalId: null,
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 540,
    },
  });

  // Serviços: Consulta só da Ana; Limpeza só da Bia (filtro de serviço).
  const consulta = await prisma.service.create({
    data: { tenantId: tenantA, name: 'Consulta', priceCents: 100 },
  });
  serviceConsultaId = consulta.id;
  const limpeza = await prisma.service.create({
    data: { tenantId: tenantA, name: 'Limpeza', priceCents: 200 },
  });
  await prisma.professionalService.create({
    data: { tenantId: tenantA, professionalId: ana.id, serviceId: consulta.id },
  });
  await prisma.professionalService.create({
    data: { tenantId: tenantA, professionalId: bia.id, serviceId: limpeza.id },
  });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

describe('getAvailableSlotsWithProfessionals: vínculo hora→funcionário', () => {
  it('2030-01-07 é segunda-feira (premissa do arquivo)', () => {
    expect(weekdayOfDate(MONDAY)).toBe(1);
  });

  it('une os slots por hora e lista QUEM atende em cada um', async () => {
    const slots = await getAvailableSlotsWithProfessionals(tenantA, MONDAY);
    const byTime = new Map(slots.map((slot) => [slot.time, slot]));

    expect(namesOf(byTime.get('08:00'))).toEqual(['Ana']);
    expect(namesOf(byTime.get('09:00'))).toEqual(['Ana', 'Bia']);
    expect(namesOf(byTime.get('11:30'))).toEqual(['Bia']);
    // Fora das duas grades não existe horário.
    expect(byTime.has('13:00')).toBe(false);
  });

  it('bloqueio do profissional tira SÓ ele do slot', async () => {
    const bia = await prisma.professional.findFirstOrThrow({
      where: { tenantId: tenantA, name: 'Bia' },
    });
    // Bloqueio 09:00–09:30: cobre o slot das 09:00, não o das 09:30.
    await prisma.professionalBlock.create({
      data: {
        tenantId: tenantA,
        professionalId: bia.id,
        date: MONDAY,
        startMinutes: 540,
        endMinutes: 570,
      },
    });

    const slots = await getAvailableSlotsWithProfessionals(tenantA, MONDAY);
    const nine = slots.find((slot) => slot.time === '09:00');
    expect(namesOf(nine)).toEqual(['Ana']);
    // 09:30 segue com as duas (Ana termina 10:00; o bloqueio não alcança).
    const nineThirty = slots.find((slot) => slot.time === '09:30');
    expect(namesOf(nineThirty)).toEqual(['Ana', 'Bia']);
  });

  it('agendamento GERAL ocupa o slot para todos os profissionais', async () => {
    await prisma.appointment.create({
      data: { tenantId: tenantA, date: MONDAY, startMinutes: 510, professionalId: null },
    });

    const slots = await getAvailableSlotsWithProfessionals(tenantA, MONDAY);
    expect(slots.find((slot) => slot.time === '08:30')).toBeUndefined();
  });

  it('serviço filtra profissionais com vínculos (mesma regra do agendamento)', async () => {
    // Bia atende só Limpeza — para Consulta, 09:00 fica só com a Ana.
    const slots = await getAvailableSlotsWithProfessionals(tenantA, MONDAY, {
      serviceId: serviceConsultaId,
    });
    const nine = slots.find((slot) => slot.time === '09:00');
    expect(namesOf(nine)).toEqual(['Ana']);
  });

  it('tenant sem profissionais ativos cai na agenda geral (professionals vazio)', async () => {
    const slots = await getAvailableSlotsWithProfessionals(tenantC, MONDAY);
    expect(slots.map((slot) => slot.time)).toEqual(['08:00', '08:30']);
    for (const slot of slots) expect(slot.professionals).toEqual([]);
  });

  it('isolamento: profissional do tenant B nunca aparece para o A (e vice-versa)', async () => {
    const slotsA = await getAvailableSlotsWithProfessionals(tenantA, MONDAY);
    for (const slot of slotsA) {
      expect(namesOf(slot)).not.toContain('Carla');
    }

    const slotsB = await getAvailableSlotsWithProfessionals(tenantB, MONDAY);
    expect(namesOf(slotsB.find((slot) => slot.time === '08:00'))).toEqual(['Carla']);
    for (const slot of slotsB) {
      expect(namesOf(slot)).not.toContain('Ana');
      expect(namesOf(slot)).not.toContain('Bia');
    }
  });
});
