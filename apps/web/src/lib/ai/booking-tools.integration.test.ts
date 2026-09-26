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
    data: { tenantId, name: 'Corte de cabelo', priceCents: 5000, durationMinutes: 40 },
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
      await executeAgentTool(tenantId, 'book_appointment', { date: bookDate, time: '08:00' }),
    ) as { sucesso: boolean; erro: string; horarios_disponiveis: string[] };
    expect(json.sucesso).toBe(false);
    expect(json.erro).toBe('esse horário acabou de ser ocupado');
    expect(json.horarios_disponiveis).toEqual(['08:30', '09:00', '09:30']);
  });

  it('horário fora da grade → falha com os horários livres do dia', async () => {
    const json = JSON.parse(
      await executeAgentTool(tenantId, 'book_appointment', { date: bookDate, time: '22:00' }),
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
