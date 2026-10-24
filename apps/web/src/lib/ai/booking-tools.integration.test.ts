/**
 * Tools de agendamento da IA (Fase 6): banco REAL, sem rede. Cobre o
 * fluxo completo do function calling — get_available_slots (com e sem
 * data), book_appointment com ctx da conversa (vínculo contato/conversa,
 * serviço resolvido por NOME, notificação no sino), falhas que devolvem
 * horarios_disponiveis para o LLM reofertar na mesma rodada, auditoria
 * com metadata mínima e o gate hasAgentKnowledge ligado pela agenda.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { buildAgentToolSet, executeAgentTool, hasAgentKnowledge } from '@/lib/ai/agent-tools';
import {
  addDaysToDate,
  getAvailableSlots,
  getBrazilDateParts,
  WEEKDAY_LABELS_PT,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

// Janelas em TODOS os dias (08:00–10:00) — as tools usam o "hoje" real,
// então a grade precisa cobrir qualquer dia da semana.
const ALL_DAYS_WINDOWS = Array.from({ length: 7 }, (_, dayOfWeek) => ({
  dayOfWeek,
  startMinutes: 480,
  endMinutes: 600,
}));

async function seedTenant(suffix: string) {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `booking-${suffix}-${runId}`, name: `Booking ${suffix}`, planId: starter.id },
  });
  tenantIds.push(tenant.id);
  return tenant;
}

let tenantId = '';
let contactId = '';
let conversationId = '';
let serviceId = '';
let bookDate = ''; // hoje real + 7 dias (sempre no futuro, sempre com janela)

beforeAll(async () => {
  const tenant = await seedTenant('a');
  tenantId = tenant.id;
  bookDate = addDaysToDate(getBrazilDateParts().date, 7);

  const contact = await prisma.contact.create({
    data: { tenantId, name: 'Ana Cliente', phone: `5511${parseInt(runId.slice(0, 8), 16)}` },
  });
  contactId = contact.id;
  const conversation = await prisma.conversation.create({
    data: { tenantId, contactId: contact.id, status: 'OPEN' },
  });
  conversationId = conversation.id;

  const service = await prisma.service.create({
    data: { tenantId, name: 'Corte de cabelo', priceCents: 5000, durationMinutes: 30 },
  });
  serviceId = service.id;

  await prisma.availabilityWindow.createMany({
    data: ALL_DAYS_WINDOWS.map((window) => ({ tenantId, ...window })),
  });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }); // cascade limpa tudo
  await prisma.$disconnect();
});

describe('get_available_slots', () => {
  it('com data: devolve data, dia da semana e horários livres', async () => {
    const json = JSON.parse(
      await executeAgentTool(tenantId, 'get_available_slots', { date: bookDate }),
    ) as {
      data: string;
      dia_semana: string;
      horarios_disponiveis: string[];
    };
    expect(json.data).toBe(bookDate);
    expect(json.dia_semana).toBe(WEEKDAY_LABELS_PT[weekdayOfDate(bookDate)]);
    expect(json.horarios_disponiveis).toEqual(['08:00', '08:30', '09:00', '09:30']);
  });

  it('com data inválida (formato errado): sanitizer descarta e lista os próximos dias', async () => {
    const json = JSON.parse(
      await executeAgentTool(tenantId, 'get_available_slots', { date: 'amanhã' }),
    ) as {
      hoje_brasilia: string;
      dias: Array<{ data: string; dia_semana: string; horarios_disponiveis: string[] }>;
    };
    expect(json.hoje_brasilia).toBe(getBrazilDateParts().date);
    expect(json.dias.length).toBeGreaterThanOrEqual(2); // hoje pode ter passado; amanhã+ sempre têm
    expect(json.dias[0]?.horarios_disponiveis.length).toBeGreaterThan(0);
    for (const day of json.dias) {
      expect(day.data).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('tenant SEM grade → mensagem clara, sem inventar horário', async () => {
    const empty = await seedTenant('no-windows');
    const json = JSON.parse(await executeAgentTool(empty.id, 'get_available_slots', {})) as {
      dias: unknown[];
      mensagem: string;
    };
    expect(json.dias).toEqual([]);
    expect(json.mensagem).toContain('não configurou horários');
  });
});

describe('book_appointment (com ctx da conversa)', () => {
  it('sucesso: vínculo contato/conversa/serviço + notificação no sino + auditoria', async () => {
    const json = JSON.parse(
      await executeAgentTool(
        tenantId,
        'book_appointment',
        { date: bookDate, time: '08:00', service: 'corte' },
        { conversationId, contactId, contactName: 'Ana Cliente' },
      ),
    ) as { sucesso: boolean; data: string; horario: string; mensagem: string };
    expect(json.sucesso).toBe(true);
    expect(json.horario).toBe('08:00');
    expect(json.mensagem).toContain('confirmado');

    const appointment = await prisma.appointment.findFirstOrThrow({
      where: { tenantId, date: bookDate, startMinutes: 480 },
    });
    expect(appointment.conversationId).toBe(conversationId);
    expect(appointment.contactId).toBe(contactId);
    expect(appointment.serviceId).toBe(serviceId); // resolvido por NOME ('corte')

    const notification = await prisma.notification.findFirstOrThrow({
      where: { appointmentId: appointment.id },
    });
    expect(notification.body).toContain('Ana Cliente');
    expect(notification.body).toContain('Corte de cabelo'); // nome canônico do serviço
    expect(notification.link).toBe('/painel/agenda');

    const toolAudits = await prisma.auditLog.findMany({
      where: { tenantId, action: 'ai.tool.executed' },
      orderBy: { createdAt: 'desc' },
      take: 3,
    });
    expect(toolAudits.map((row) => row.metadata)).toContainEqual({ tool: 'book_appointment' });

    const bookAudits = await prisma.auditLog.findMany({
      where: { tenantId, action: 'appointment.booked' },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    expect(bookAudits[0]?.metadata).toEqual({
      appointmentId: appointment.id,
      source: 'whatsapp', // ctx tem conversationId → origem WhatsApp
    });
  });

  it('slot já ocupado: falha com horarios_disponiveis para o LLM reofertar', async () => {
    const json = JSON.parse(
      await executeAgentTool(tenantId, 'book_appointment', {
        date: bookDate,
        time: '08:00',
        service: 'corte',
      }),
    ) as { sucesso: boolean; erro: string; horarios_disponiveis: string[] };
    expect(json.sucesso).toBe(false);
    // Sequencial: a pré-checagem vê o primeiro já gravado.
    expect(json.erro).toBe('esse horário não está disponível');
    expect(json.horarios_disponiveis).toEqual(['08:30', '09:00', '09:30']);
  });

  it('horário fora da grade → falha com os horários livres do dia', async () => {
    const json = JSON.parse(
      await executeAgentTool(tenantId, 'book_appointment', {
        date: bookDate,
        time: '22:00',
        service: 'corte',
      }),
    ) as { sucesso: boolean; erro: string; horarios_disponiveis: string[] };
    expect(json.sucesso).toBe(false);
    expect(json.erro).toBe('horário fora do horário de atendimento da empresa');
    expect(json.horarios_disponiveis).toEqual(['08:30', '09:00', '09:30']);
  });

  it('sem data/horário (sanitizer limpou) → falha amigável', async () => {
    const json = JSON.parse(
      await executeAgentTool(tenantId, 'book_appointment', { client_name: 'Ana' }),
    ) as { sucesso: boolean; erro: string };
    expect(json).toEqual({ sucesso: false, erro: 'data e horário são obrigatórios' });
  });
});

describe('hasAgentKnowledge com agenda', () => {
  it('tenant só com janelas de agenda → true; vazio → false', async () => {
    expect(await hasAgentKnowledge(tenantId)).toBe(true);

    const empty = await seedTenant('empty-gate');
    expect(await hasAgentKnowledge(empty.id)).toBe(false);
  });
});

describe('buildAgentToolSet', () => {
  it('executor prende o tenant — tool de agendamento usa o tenant certo', async () => {
    const set = buildAgentToolSet(tenantId);
    const json = JSON.parse(await set.execute('get_available_slots', { date: bookDate })) as {
      horarios_disponiveis: string[];
    };
    // 08:00 está ocupado (bookado acima) — só o tenant certo enxerga isso.
    expect(json.horarios_disponiveis).toEqual(['08:30', '09:00', '09:30']);
  });
});

describe('get_upcoming_appointments / cancel / reschedule (evolução da IA)', () => {
  const ctx = () => ({ conversationId, contactId, contactName: 'Ana Cliente' });

  it('consulta lista SÓ os agendamentos do cliente da conversa; args forjados são ignorados', async () => {
    const json = JSON.parse(
      await executeAgentTool(tenantId, 'get_upcoming_appointments', {}, ctx()),
    ) as {
      sucesso?: boolean;
      total: number;
      agendamentos: Array<{ data: string; horario: string; servico?: string }>;
    };
    expect(json.total).toBeGreaterThanOrEqual(1);
    const own = json.agendamentos.find((a) => a.horario === '08:00');
    expect(own).toEqual({
      data: bookDate,
      horario: '08:00',
      status: 'CONFIRMED',
      duracao_min: 30,
      servico: 'Corte de cabelo',
    });

    // args forjados (outro contactId) não mudam nada: o vínculo vem do ctx.
    const otherContact = await prisma.contact.create({
      data: { tenantId, name: 'Outro Cliente', phone: `5511${parseInt(runId.slice(0, 8), 16)}9` },
    });
    await prisma.appointment.create({
      data: {
        tenantId,
        contactId: otherContact.id,
        date: bookDate,
        startMinutes: 540, // 09:00
      },
    });
    const forged = JSON.parse(
      await executeAgentTool(
        tenantId,
        'get_upcoming_appointments',
        { contactId: otherContact.id },
        ctx(),
      ),
    ) as { total: number; agendamentos: Array<{ horario: string }> };
    expect(forged.total).toBe(1);
    expect(forged.agendamentos.map((a) => a.horario)).not.toContain('09:00');

    // Agendamento de OUTRO tenant jamais aparece.
    const other = await seedTenant('isolamento');
    const otherContactB = await prisma.contact.create({
      data: {
        tenantId: other.id,
        name: 'Cliente B',
        phone: `5511${parseInt(runId.slice(0, 8), 16)}8`,
      },
    });
    await prisma.appointment.create({
      data: {
        tenantId: other.id,
        contactId: otherContactB.id,
        date: bookDate,
        startMinutes: 540,
      },
    });
    const afterOther = JSON.parse(
      await executeAgentTool(tenantId, 'get_upcoming_appointments', {}, ctx()),
    ) as { total: number };
    expect(afterOther.total).toBe(1);

    await prisma.appointment.deleteMany({ where: { tenantId, contactId: otherContact.id } });
    await prisma.contact.deleteMany({ where: { id: otherContact.id } });
  });

  it('consulta SEM vínculo de contato (chat do painel) → erro honesto, nunca lista terceiros', async () => {
    const json = JSON.parse(await executeAgentTool(tenantId, 'get_upcoming_appointments', {})) as {
      sucesso: boolean;
      erro: string;
    };
    expect(json.sucesso).toBe(false);
    expect(json.erro).toContain('vínculo');
  });

  it('cancelar: só o agendamento do próprio cliente; linha vira CANCELLED (histórico), notificação some e o slot volta aos livres; audit appointment.cancel', async () => {
    // Reserva 08:30 para a Ana pela tool e cancela em seguida.
    const booked = JSON.parse(
      await executeAgentTool(
        tenantId,
        'book_appointment',
        { date: bookDate, time: '08:30', service: 'corte' },
        ctx(),
      ),
    ) as { sucesso: boolean };
    expect(booked.sucesso).toBe(true);
    const row = await prisma.appointment.findFirstOrThrow({
      where: { tenantId, date: bookDate, startMinutes: 510 },
    });
    expect(await prisma.notification.count({ where: { appointmentId: row.id } })).toBeGreaterThan(
      0,
    );

    const json = JSON.parse(
      await executeAgentTool(
        tenantId,
        'cancel_appointment',
        { date: bookDate, time: '08:30' },
        ctx(),
      ),
    ) as { sucesso: boolean; mensagem: string };
    expect(json.sucesso).toBe(true);
    expect(json.mensagem).toContain('cancelado');
    // Cancelamento é SUAVE: a linha fica (histórico) com status CANCELLED
    // e o slot volta aos livres — a pré-checagem ignora cancelados.
    const canceledRow = await prisma.appointment.findFirstOrThrow({
      where: { tenantId, date: bookDate, startMinutes: 510 },
    });
    expect(canceledRow.status).toBe('CANCELLED');
    expect(canceledRow.canceledAt).not.toBeNull();
    const freeSlots = await getAvailableSlots(tenantId, bookDate, {});
    expect(freeSlots).toContain('08:30');
    expect(await prisma.notification.count({ where: { appointmentId: row.id } })).toBe(0);

    const cancelAudit = await prisma.auditLog.findFirst({
      where: {
        tenantId,
        action: 'appointment.cancel',
        metadata: { path: ['appointmentId'], equals: row.id },
      },
    });
    expect(cancelAudit).not.toBeNull();

    // Horário de OUTRO tenant (09:00 do tenant B): cancelar de A não acha
    // e NÃO derruba o agendamento alheio.
    const otherTenant = await seedTenant('cancel-isolamento');
    const otherContact = await prisma.contact.create({
      data: {
        tenantId: otherTenant.id,
        name: 'Cliente C',
        phone: `5511${parseInt(runId.slice(0, 8), 16)}7`,
      },
    });
    const foreignAppointment = await prisma.appointment.create({
      data: {
        tenantId: otherTenant.id,
        contactId: otherContact.id,
        date: bookDate,
        startMinutes: 540,
      },
    });
    const foreign = JSON.parse(
      await executeAgentTool(
        tenantId,
        'cancel_appointment',
        { date: bookDate, time: '09:00' },
        ctx(),
      ),
    ) as { sucesso: boolean; erro: string };
    expect(foreign).toEqual({
      sucesso: false,
      erro: 'não há agendamento deste cliente nesse horário',
    });
    expect(await prisma.appointment.count({ where: { id: foreignAppointment.id } })).toBe(1);

    // Sem data/horário válidos (sanitizer limpou args forjados) → erro amigável.
    const empty = JSON.parse(
      await executeAgentTool(tenantId, 'cancel_appointment', { date: 'amanhã' }, ctx()),
    ) as { sucesso: boolean; erro: string };
    expect(empty).toEqual({ sucesso: false, erro: 'data e horário são obrigatórios' });
  });

  it('remarcar: reserva o novo, libera o antigo e preserva o serviço', async () => {
    await executeAgentTool(
      tenantId,
      'book_appointment',
      { date: bookDate, time: '08:30', service: 'corte' },
      ctx(),
    );
    // A linha deste teste (08:30 pode ter outra linha CANCELLADA de teste
    // anterior — cancelamento é suave e mantém o histórico).
    const old = await prisma.appointment.findFirstOrThrow({
      where: { tenantId, date: bookDate, startMinutes: 510 },
      orderBy: { createdAt: 'desc' },
    });

    const json = JSON.parse(
      await executeAgentTool(
        tenantId,
        'reschedule_appointment',
        { date: bookDate, time: '08:30', new_date: bookDate, new_time: '09:30' },
        ctx(),
      ),
    ) as {
      sucesso: boolean;
      data_anterior: string;
      horario_anterior: string;
      nova_data: string;
      novo_horario: string;
    };
    expect(json.sucesso).toBe(true);
    expect(json.data_anterior).toBe(bookDate);
    expect(json.horario_anterior).toBe('08:30');
    expect(json.nova_data).toBe(bookDate);
    expect(json.novo_horario).toBe('09:30');

    // O antigo vira CANCELLED com histórico RESCHEDULED (cancelamento
    // suave) e o novo nasce no slot 09:30 preservando contato/serviço.
    const oldCanceled = await prisma.appointment.findUniqueOrThrow({
      where: { id: old.id },
    });
    expect(oldCanceled.status).toBe('CANCELLED');
    const oldHistory = await prisma.appointmentHistory.findFirst({
      where: { appointmentId: old.id, kind: 'RESCHEDULED' },
    });
    expect(oldHistory).not.toBeNull();
    const moved = await prisma.appointment.findFirstOrThrow({
      where: { tenantId, date: bookDate, startMinutes: 570 },
    });
    expect(moved.serviceId).toBe(old.serviceId); // serviço preservado
    expect(moved.contactId).toBe(contactId);
  });

  it('remarcar para slot ocupado → falha com horários livres e o agendamento ORIGINAL fica intacto', async () => {
    const before = await prisma.appointment.count({
      where: { tenantId, date: bookDate, startMinutes: 480 },
    });
    // 08:00 está ocupado (fixture) — nova reserva colide; o antigo não pode ser tocado.
    const json = JSON.parse(
      await executeAgentTool(
        tenantId,
        'reschedule_appointment',
        { date: bookDate, time: '08:00', new_date: bookDate, new_time: '08:00' },
        ctx(),
      ),
    ) as { sucesso: boolean; erro: string; horarios_disponiveis: string[] };
    expect(json.sucesso).toBe(false);
    expect(json.erro).toBe('esse horário acabou de ser ocupado');
    expect(json.horarios_disponiveis).toEqual(expect.arrayContaining(['08:30', '09:00']));
    expect(
      await prisma.appointment.count({ where: { tenantId, date: bookDate, startMinutes: 480 } }),
    ).toBe(before);
  });
});
