/**
 * Módulo profissional de agenda (evolução): banco REAL, sem rede. Cobre
 * as regras novas — configurações com gates reais (antecedência mínima,
 * horizonte máximo, confirmação pelo cliente), duração ocupando múltiplos
 * slots, intervalo entre atendimentos, CONCORRÊNCIA (dois pedidos
 * simultâneos no mesmo slot → exatamente UM vence), cancelamento suave
 * com histórico, remarcação atômica com histórico, transições de status
 * (CANCELLED terminal), bloqueios da empresa (feriados) e as consultas
 * do painel (overview com filtros, listagem paginada, detalhe com
 * histórico). Datas determinísticas via `now` injetado.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import {
  createProfessional,
  createTenantBlock,
  deleteTenantBlock,
  listTenantBlocks,
  TenantBlockError,
} from '@/lib/agenda/professionals';
import {
  addDaysToDate,
  bookAppointment,
  cancelAppointment,
  getAvailableSlots,
  getBrazilDateParts,
  readAgendaSettings,
  rescheduleAppointment,
  saveAgendaSettings,
  saveAvailabilityWindows,
  updateAppointmentStatus,
} from '@/lib/agenda/scheduling-core';
import {
  getAgendaOverview,
  getAppointmentDetail,
  listAppointments,
} from '@/lib/agenda/appointments';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
const userIds: string[] = [];

// "Agora" fixo: segunda 2026-01-12, 10:00 BRT (13:00 UTC).
const NOW = new Date('2026-01-12T13:00:00Z');
const MONDAY = '2026-01-12';
const TUESDAY = '2026-01-13';

// Janelas em TODOS os dias 08:00–12:00 — os testes de gate usam datas
// relativas ao `now` fixo sem depender do dia da semana.
const ALL_DAYS_WINDOWS = Array.from({ length: 7 }, (_, dayOfWeek) => ({
  dayOfWeek,
  startMinutes: 480,
  endMinutes: 720,
}));

async function seedTenant(suffix: string, windows = ALL_DAYS_WINDOWS) {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: {
      slug: `agenda-mod-${suffix}-${runId}`,
      name: `Agenda Mod ${suffix}`,
      planId: starter.id,
    },
  });
  tenantIds.push(tenant.id);
  // Assinatura ativa: createProfessional exige (gate de plano).
  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: starter.id, status: 'ACTIVE' },
  });
  await saveAvailabilityWindows(tenant.id, windows);
  return tenant;
}

/** Usuário REAL do painel (createdById/canceledById/actorUserId são FK
 * uuid para User — o histórico guarda QUEM fez a mudança). */
async function seedUser(tenantId: string, name: string): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `${name.replace(/\s+/g, '.')}.${runId}@teste.local`, name },
  });
  userIds.push(user.id);
  await prisma.userTenant.create({ data: { userId: user.id, tenantId, role: 'OWNER' } });
  return user.id;
}

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }); // cascade limpa tudo
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }); // User não cai no cascade do tenant
  await prisma.$disconnect();
});

describe('configurações da agenda (uma linha por tenant)', () => {
  it('nasce com defaults; salvar troca só o que veio; texto vazio vira null', async () => {
    const fresh = await seedTenant('settings');
    const defaults = await readAgendaSettings(fresh.id);
    expect(defaults).toMatchObject({
      timezone: 'America/Sao_Paulo',
      defaultDurationMinutes: 30,
      defaultGapMinutes: 0,
      minLeadMinutes: 0,
      maxDaysAhead: 0,
      requireClientConfirmation: false,
      aiCanCancel: true,
      aiCanReschedule: true,
      aiAutoAssignProfessional: true,
      cancellationPolicy: null,
      confirmationMessage: null,
      cancellationMessage: null,
    });

    await saveAgendaSettings(fresh.id, {
      defaultDurationMinutes: 60,
      requireClientConfirmation: true,
      aiCanCancel: false,
      cancellationPolicy: '  Cancelamento até 24h antes.  ',
      confirmationMessage: '   ',
    });
    const saved = await readAgendaSettings(fresh.id);
    expect(saved.defaultDurationMinutes).toBe(60);
    expect(saved.requireClientConfirmation).toBe(true);
    expect(saved.aiCanCancel).toBe(false);
    expect(saved.aiCanReschedule).toBe(true); // intocado
    expect(saved.cancellationPolicy).toBe('Cancelamento até 24h antes.');
    expect(saved.confirmationMessage).toBeNull(); // só espaços → null
  });

  it('gate de antecedência mínima: perto demais é recusado; com folga passa', async () => {
    const fresh = await seedTenant('minlead');
    await saveAgendaSettings(fresh.id, { minLeadMinutes: 120 });

    // 11:00 BRT (60 min à frente) < 120 min de antecedência → recusado.
    const early = await bookAppointment(fresh.id, { date: MONDAY, time: '11:00' }, NOW);
    expect(early.ok).toBe(false);
    expect(early.ok ? '' : early.error).toContain('antecedência');

    // Antecedência menor (60): 11:30 fica a 90 min de 10:00 → passa.
    await saveAgendaSettings(fresh.id, { minLeadMinutes: 60 });
    const ok = await bookAppointment(fresh.id, { date: MONDAY, time: '11:30' }, NOW);
    expect(ok.ok).toBe(true);
  });

  it('gate de horizonte máximo: além de maxDaysAhead é recusado; dentro passa', async () => {
    const fresh = await seedTenant('maxdays');
    await saveAgendaSettings(fresh.id, { maxDaysAhead: 3 });

    const far = await bookAppointment(
      fresh.id,
      { date: addDaysToDate(MONDAY, 4), time: '09:00' },
      NOW,
    );
    expect(far.ok).toBe(false);
    expect(far.ok ? '' : far.error).toContain('limite');

    const near = await bookAppointment(fresh.id, { date: TUESDAY, time: '09:00' }, NOW);
    expect(near.ok).toBe(true);
  });

  it('requireClientConfirmation: agendamento da IA nasce PENDING; do painel CONFIRMED', async () => {
    const fresh = await seedTenant('confirm');
    await saveAgendaSettings(fresh.id, { requireClientConfirmation: true });

    const ai = await bookAppointment(fresh.id, { date: TUESDAY, time: '09:00', origin: 'AI' }, NOW);
    expect(ai.ok).toBe(true);
    const aiRow = await prisma.appointment.findUniqueOrThrow({
      where: { id: ai.ok ? ai.appointmentId : '' },
    });
    expect(aiRow.status).toBe('PENDING');

    const panel = await bookAppointment(fresh.id, { date: TUESDAY, time: '10:00' }, NOW);
    expect(panel.ok).toBe(true);
    const panelRow = await prisma.appointment.findUniqueOrThrow({
      where: { id: panel.ok ? panel.appointmentId : '' },
    });
    expect(panelRow.status).toBe('CONFIRMED');
  });
});

describe('duração e intervalo (agendamento profissional)', () => {
  it('duração de 60 min bloqueia DOIS slots de 30; o slot seguinte fica livre', async () => {
    const fresh = await seedTenant('duration');
    const booked = await bookAppointment(
      fresh.id,
      { date: TUESDAY, time: '09:00', durationMinutes: 60 },
      NOW,
    );
    expect(booked.ok).toBe(true);

    const free = await getAvailableSlots(fresh.id, TUESDAY, { now: NOW });
    expect(free).not.toContain('09:00');
    expect(free).not.toContain('09:30');
    expect(free).toContain('10:00'); // fim exclusivo da faixa [540, 600)
  });

  it('duração de 60 min encostando na janela: 11:30 → recusado (fim 12:30 > 12:00)', async () => {
    const fresh = await seedTenant('duration-edge');
    const edge = await bookAppointment(
      fresh.id,
      { date: TUESDAY, time: '11:30', durationMinutes: 60 },
      NOW,
    );
    expect(edge.ok).toBe(false);
  });

  it('intervalo do profissional: 30 min de folga após o atendimento; 60 min de folga recusa', async () => {
    const fresh = await seedTenant('gap');
    const professional = await createProfessional(fresh.id, {
      name: 'Dra. Folga',
      gapMinutes: 30,
    });

    const first = await bookAppointment(
      fresh.id,
      { date: TUESDAY, time: '09:00', professionalId: professional.id },
      NOW,
    );
    expect(first.ok).toBe(true);

    // 09:30 colide com a folga de 30 min após 09:00 → recusado.
    const tight = await bookAppointment(
      fresh.id,
      { date: TUESDAY, time: '09:30', professionalId: professional.id },
      NOW,
    );
    expect(tight.ok).toBe(false);
    expect(tight.ok ? '' : tight.error).toBe('esse horário não está disponível');

    // 10:00 = fim 09:30 + 30 min de folga → passa.
    const spaced = await bookAppointment(
      fresh.id,
      { date: TUESDAY, time: '10:00', professionalId: professional.id },
      NOW,
    );
    expect(spaced.ok).toBe(true);

    // Com folga de 60, 10:00 (30 min após o fim de 09:30) recusa.
    const fresh2 = await seedTenant('gap60');
    const professional2 = await createProfessional(fresh2.id, {
      name: 'Dr. Folga 60',
      gapMinutes: 60,
    });
    await bookAppointment(
      fresh2.id,
      { date: TUESDAY, time: '09:00', professionalId: professional2.id },
      NOW,
    );
    const tight2 = await bookAppointment(
      fresh2.id,
      { date: TUESDAY, time: '10:00', professionalId: professional2.id },
      NOW,
    );
    expect(tight2.ok).toBe(false);
  });
});

describe('corrida de slot (dois pedidos simultâneos)', () => {
  it('Promise.all no MESMO slot: exatamente UM vence; o outro recebe erro honesto', async () => {
    const fresh = await seedTenant('race');
    const [a, b] = await Promise.all([
      bookAppointment(fresh.id, { date: TUESDAY, time: '09:00', clientName: 'A' }, NOW),
      bookAppointment(fresh.id, { date: TUESDAY, time: '09:00', clientName: 'B' }, NOW),
    ]);
    const oks = [a, b].filter((result) => result.ok);
    expect(oks.length).toBe(1);

    const loser = a.ok ? b : a;
    expect(loser.ok).toBe(false);
    expect(loser.ok ? '' : loser.error).toMatch(/ocupado|disponível/);

    const rows = await prisma.appointment.findMany({
      where: { tenantId: fresh.id, date: TUESDAY, startMinutes: 540, status: { not: 'CANCELLED' } },
    });
    expect(rows.length).toBe(1);
  });
});

describe('cancelamento suave com histórico', () => {
  it('linha fica CANCELLED com canceledAt/By + histórico CANCELLED; slot volta', async () => {
    const fresh = await seedTenant('softcancel');
    const panelUserId = await seedUser(fresh.id, 'Atendente Painel');
    const booked = await bookAppointment(
      fresh.id,
      { date: TUESDAY, time: '09:00', createdById: panelUserId },
      NOW,
    );
    expect(booked.ok).toBe(true);
    const id = booked.ok ? booked.appointmentId : '';

    const cancelled = await cancelAppointment(fresh.id, id, {
      actorSource: 'Painel',
      actorUserId: panelUserId,
    });
    expect(cancelled).toBe(true);

    const row = await prisma.appointment.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('CANCELLED');
    expect(row.canceledAt).not.toBeNull();
    expect(row.canceledById).toBe(panelUserId);

    const history = await prisma.appointmentHistory.findMany({
      where: { appointmentId: id },
      orderBy: { createdAt: 'asc' },
    });
    expect(history.map((entry) => entry.kind)).toEqual(['CREATED', 'CANCELLED']);
    expect(history[0]?.actorUserId).toBe(panelUserId);
    expect(history[1]?.actorSource).toBe('Painel');
    expect(history[1]?.actorUserId).toBe(panelUserId);

    expect(await getAvailableSlots(fresh.id, TUESDAY, { now: NOW })).toContain('09:00');
  });
});

describe('remarcação atômica com histórico', () => {
  it('sucesso: novo nasce com CREATED, antigo vira CANCELLED + RESCHEDULED; serviço preservado', async () => {
    const fresh = await seedTenant('resched');
    const service = await prisma.service.create({
      data: { tenantId: fresh.id, name: 'Corte', priceCents: 1000, durationMinutes: 30 },
    });
    const booked = await bookAppointment(
      fresh.id,
      { date: TUESDAY, time: '09:00', serviceId: service.id },
      NOW,
    );
    expect(booked.ok).toBe(true);
    const oldId = booked.ok ? booked.appointmentId : '';

    const result = await rescheduleAppointment(
      fresh.id,
      oldId,
      TUESDAY,
      '11:00',
      { actorSource: 'Painel' },
      NOW,
    );
    expect(result.ok).toBe(true);

    const oldRow = await prisma.appointment.findUniqueOrThrow({ where: { id: oldId } });
    expect(oldRow.status).toBe('CANCELLED');
    const oldHistory = await prisma.appointmentHistory.findMany({
      where: { appointmentId: oldId },
      orderBy: { createdAt: 'asc' },
    });
    expect(oldHistory.map((entry) => entry.kind)).toEqual(['CREATED', 'RESCHEDULED']);

    const newRow = await prisma.appointment.findFirstOrThrow({
      where: { tenantId: fresh.id, date: TUESDAY, startMinutes: 660 },
    });
    expect(newRow.serviceId).toBe(service.id); // serviço preservado
    const newHistory = await prisma.appointmentHistory.findMany({
      where: { appointmentId: newRow.id },
    });
    expect(newHistory.map((entry) => entry.kind)).toEqual(['CREATED']);

    // O slot antigo voltou aos livres; o novo saiu.
    const free = await getAvailableSlots(fresh.id, TUESDAY, { now: NOW });
    expect(free).toContain('09:00');
    expect(free).not.toContain('11:00');
  });

  it('falha para slot ocupado: o agendamento ORIGINAL fica intacto', async () => {
    const fresh = await seedTenant('resched-fail');
    await bookAppointment(fresh.id, { date: TUESDAY, time: '10:00' }, NOW);
    const booked = await bookAppointment(fresh.id, { date: TUESDAY, time: '09:00' }, NOW);
    expect(booked.ok).toBe(true);
    const oldId = booked.ok ? booked.appointmentId : '';

    const result = await rescheduleAppointment(fresh.id, oldId, TUESDAY, '10:00', {}, NOW);
    expect(result.ok).toBe(false);

    const oldRow = await prisma.appointment.findUniqueOrThrow({ where: { id: oldId } });
    expect(oldRow.status).toBe('CONFIRMED'); // intocado
    expect(oldRow.startMinutes).toBe(540);
  });
});

describe('transições de status (CANCELLED é terminal)', () => {
  it('mudança grava histórico STATUS_CHANGED de→para; cancelado não muda mais', async () => {
    const fresh = await seedTenant('status');
    const booked = await bookAppointment(fresh.id, { date: TUESDAY, time: '09:00' }, NOW);
    expect(booked.ok).toBe(true);
    const id = booked.ok ? booked.appointmentId : '';

    const noShow = await updateAppointmentStatus(fresh.id, id, 'NO_SHOW', {
      actorSource: 'Painel',
    });
    expect(noShow).toEqual({ ok: true, changed: true, status: 'NO_SHOW' });

    const history = await prisma.appointmentHistory.findMany({
      where: { appointmentId: id, kind: 'STATUS_CHANGED' },
    });
    expect(history[0]?.fromValue).toBe('CONFIRMED');
    expect(history[0]?.toValue).toBe('NO_SHOW');

    // Mesmo status → sem mudança (changed false, sem linha extra).
    const again = await updateAppointmentStatus(fresh.id, id, 'NO_SHOW');
    expect(again).toEqual({ ok: true, changed: false, status: 'NO_SHOW' });

    // CANCELLED terminal.
    const cancelled = await updateAppointmentStatus(fresh.id, id, 'CANCELLED');
    expect(cancelled.ok).toBe(true);
    const after = await updateAppointmentStatus(fresh.id, id, 'CONFIRMED');
    expect(after.ok).toBe(false);
    expect(after.ok ? '' : after.error).toContain('cancelado');
  });
});

describe('bloqueios da empresa (feriados — valem para todos)', () => {
  it('bloqueio de dia inteiro zera os slots, recusa reserva e impede bloqueio sobre agendamento', async () => {
    const fresh = await seedTenant('blocks');
    const blockedDate = addDaysToDate(TUESDAY, 1);
    await bookAppointment(fresh.id, { date: TUESDAY, time: '09:00' }, NOW);

    // Bloqueio sobre agendamento JÁ MARCADO → recusado (regra anti-queda).
    await expect(
      createTenantBlock(fresh.id, { date: TUESDAY, startMinutes: null, endMinutes: null }),
    ).rejects.toBeInstanceOf(TenantBlockError);

    // Bloqueio em dia livre → slots somem e a reserva é recusada.
    const block = await createTenantBlock(fresh.id, {
      date: blockedDate,
      startMinutes: null,
      endMinutes: null,
      reason: 'Feriado',
    });
    expect(block.reason).toBe('Feriado');
    expect(await getAvailableSlots(fresh.id, blockedDate, { now: NOW })).toEqual([]);
    const denied = await bookAppointment(fresh.id, { date: blockedDate, time: '09:00' }, NOW);
    expect(denied.ok).toBe(false);
    expect(denied.ok ? '' : denied.error).toContain('não está disponível');

    // Remover libera de novo.
    expect(await deleteTenantBlock(fresh.id, block.id)).toBe(true);
    expect(await getAvailableSlots(fresh.id, blockedDate, { now: NOW })).toContain('09:00');
    expect(await listTenantBlocks(fresh.id)).toEqual([]);
  });
});

describe('consultas do painel', () => {
  it('overview: período, filtro por profissional — tudo real', async () => {
    const fresh = await seedTenant('overview');
    const tomorrow = addDaysToDate(getBrazilDateParts(NOW).date, 1);

    // Primeiro a reserva GERAL (tenant ainda sem profissionais ativos —
    // com profissionais, o painel exige apontar quem atende); depois o
    // profissional entra e recebe o segundo agendamento.
    await bookAppointment(fresh.id, { date: tomorrow, time: '09:00', clientName: 'Geral' }, NOW);
    const professional = await createProfessional(fresh.id, { name: 'Dra. Overview' });
    await bookAppointment(
      fresh.id,
      { date: tomorrow, time: '10:00', clientName: 'Com Pro', professionalId: professional.id },
      NOW,
    );

    const all = await getAgendaOverview(fresh.id, { dateFrom: tomorrow, dateTo: tomorrow });
    expect(all.totalPeriod).toBe(2);
    expect(all.nextAppointments.length).toBe(2);
    expect(all.statusCounts.CONFIRMED).toBe(2);

    const byProfessional = await getAgendaOverview(fresh.id, {
      dateFrom: tomorrow,
      dateTo: tomorrow,
      professionalId: professional.id,
    });
    expect(byProfessional.totalPeriod).toBe(1);
    expect(byProfessional.nextAppointments[0]?.clientName).toBe('Com Pro');
  });

  it('listagem: busca por nome e paginação', async () => {
    const fresh = await seedTenant('list');
    const tomorrow = addDaysToDate(getBrazilDateParts(NOW).date, 1);
    await bookAppointment(
      fresh.id,
      { date: tomorrow, time: '09:00', clientName: 'Maria Silva' },
      NOW,
    );
    await bookAppointment(
      fresh.id,
      { date: tomorrow, time: '10:00', clientName: 'João Souza' },
      NOW,
    );

    const searched = await listAppointments(fresh.id, { search: 'maria' });
    expect(searched.total).toBe(1);
    expect(searched.rows[0]?.clientName).toBe('Maria Silva');

    const paged = await listAppointments(fresh.id, {}, { page: 1, pageSize: 1 });
    expect(paged.rows.length).toBe(1);
    expect(paged.total).toBe(2);
    expect(paged.totalPages).toBe(2);
  });

  it('detalhe: histórico com atores e origem; outro tenant não enxerga (IDOR)', async () => {
    const fresh = await seedTenant('detail');
    const booked = await bookAppointment(
      fresh.id,
      { date: TUESDAY, time: '09:00', clientName: 'Detalhe', origin: 'AI' },
      NOW,
    );
    expect(booked.ok).toBe(true);
    const id = booked.ok ? booked.appointmentId : '';

    const detail = await getAppointmentDetail(fresh.id, id);
    expect(detail).not.toBeNull();
    expect(detail?.origin).toBe('AI');
    expect(detail?.clientName).toBe('Detalhe');
    expect(detail?.history[0]?.kind).toBe('CREATED');
    expect(detail?.history[0]?.actorSource).toBe('IA');

    // IDOR: outro tenant não enxerga.
    const other = await seedTenant('detail-other');
    expect(await getAppointmentDetail(other.id, id)).toBeNull();
  });
});
