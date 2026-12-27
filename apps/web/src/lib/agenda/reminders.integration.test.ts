/**
 * Lembretes de agendamento no banco REAL com canal de envio MOCKADO
 * (nunca chama a Meta): configuração explícita obrigatória, janela de
 * atraso, marcador anti-duplicidade, opt-out respeitado e texto em pt-BR.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  getBrazilDateParts,
  readAgendaSettings,
  saveAgendaSettings,
} from '@/lib/agenda/scheduling-core';
import { processDueReminders } from '@/lib/agenda/reminders';
import { registerWhatsAppOptOut } from '@/lib/whatsapp/marketing-opt-out';

const runId = randomUUID().slice(0, 8);

// Canal fake: grava os envios sem sair da máquina.
const sentMessages: { to: string; body: string }[] = [];
const channelStub = vi.hoisted(() => ({
  loadMetaReplyChannel: vi.fn(),
  loadEvolutionReplyChannel: vi.fn(),
}));
vi.mock('@/lib/whatsapp/reply-channel', () => channelStub);

function channelFor(tenantId: string, tenantName: string) {
  return {
    channel: {
      provider: 'meta' as const,
      tenantId,
      tenantName,
      rateLimitId: `conn-${runId}`,
      send: async (to: string, body: string) => {
        sentMessages.push({ to, body });
        return `wamid-${sentMessages.length}`;
      },
    },
  };
}

// "Agora" fixo: 2026-01-12 (segunda), 10:00 BRT (13:00 UTC).
const NOW = new Date('2026-01-12T13:00:00Z');
const TODAY = getBrazilDateParts(NOW).date;

let tenantId = '';
let contactId = '';

beforeAll(async () => {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `reminders-${runId}`, name: 'Clínica Lembretes', planId: plan.id },
  });
  tenantId = tenant.id;
  await prisma.subscription.create({
    data: { tenantId, planId: plan.id, status: 'ACTIVE' },
  });
  const contact = await prisma.contact.create({
    data: { tenantId, name: 'Paciente Lembrete', phone: '5511999998888' },
  });
  contactId = contact.id;

  // Lembrete 1 ligado: 120 min antes. (Padrão é DESLIGADO — testamos.)
  await saveAgendaSettings(tenantId, { reminderBeforeMinutes1: 120 });

  // Linha de conexão REAL (o código só chama o loader mockado quando a
  // conexão existe) — token fictício nunca é usado (loader é mock).
  await prisma.whatsAppConnection.create({
    data: {
      tenantId,
      phoneNumberId: `555${runId}`,
      businessAccountId: '9999',
      accessTokenEncrypted: 'fake-encrypted-token',
      verifyTokenHash: 'fake-hash',
      status: 'ACTIVE',
      displayName: 'Conexão de teste',
    },
  });

  // Conexão fake do canal (o mock devolve sempre este canal).
  channelStub.loadMetaReplyChannel.mockResolvedValue(channelFor(tenantId, tenant.name));
  channelStub.loadEvolutionReplyChannel.mockResolvedValue({ skip: 'skip:not-configured' });

  sentMessages.length = 0;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
});

function startMinutesFor(offsetMinutes: number): number {
  // 10:00 BRT = 600 min + offset; dentro do mesmo dia (máx 150).
  return 600 + offsetMinutes;
}

describe('processDueReminders', () => {
  it('configuração desligada por padrão → nada é enviado', async () => {
    const other = await prisma.tenant.create({
      data: {
        slug: `reminders-off-${runId}`,
        name: 'Sem Lembretes',
        planId: (await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } })).id,
      },
    });
    await prisma.subscription.create({
      data: {
        tenantId: other.id,
        planId: (await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } })).id,
        status: 'ACTIVE',
      },
    });
    const contact = await prisma.contact.create({
      data: { tenantId: other.id, name: 'Sem Lembrete', phone: '5511977776666' },
    });
    await prisma.appointment.create({
      data: {
        tenantId: other.id,
        date: TODAY,
        startMinutes: 700,
        status: 'CONFIRMED',
        contactId: contact.id,
      },
    });
    const settings = await readAgendaSettings(other.id);
    expect(settings.reminderBeforeMinutes1).toBeNull();

    const before = sentMessages.length;
    await processDueReminders(NOW);
    expect(sentMessages.length).toBe(before);
    await prisma.tenant.deleteMany({ where: { id: other.id } });
  });

  it('envia quando a janela do lembrete chegou e marca para não duplicar', async () => {
    const appointment = await prisma.appointment.create({
      data: {
        tenantId,
        date: TODAY,
        startMinutes: startMinutesFor(115), // 11:55; lembrete 120min → 09:55, já devido às 10:00
        status: 'CONFIRMED',
        contactId,
      },
    });
    const result = await processDueReminders(NOW);
    expect(result.sent).toBe(1);

    const message = sentMessages.at(-1);
    expect(message?.to).toBe('5511999998888');
    expect(message?.body).toContain('Lembrete');
    expect(message?.body).toContain('Paciente Lembrete');
    expect(message?.body).toContain('11:55');

    const updated = await prisma.appointment.findUniqueOrThrow({
      where: { id: appointment.id },
      select: { reminderSentMarkers: true },
    });
    expect(updated.reminderSentMarkers).toEqual([120]);

    // Segunda varredura: idempotente (marcador impede envio duplicado).
    const second = await processDueReminders(NOW);
    expect(second.sent).toBe(0);
  });

  it('não envia antes da hora do lembrete', async () => {
    const appointment = await prisma.appointment.create({
      data: {
        tenantId,
        date: TODAY,
        startMinutes: startMinutesFor(130), // 12:10; lembrete 120min → 10:10, ainda não devido às 10:00
        status: 'CONFIRMED',
        contactId,
      },
    });
    const before = sentMessages.length;
    const result = await processDueReminders(NOW);
    expect(result.sent).toBe(0);
    expect(sentMessages.length).toBe(before);
    const updated = await prisma.appointment.findUniqueOrThrow({
      where: { id: appointment.id },
      select: { reminderSentMarkers: true },
    });
    expect(updated.reminderSentMarkers).toEqual([]);
  });

  it('não envia para quem pediu para sair (opt-out)', async () => {
    await registerWhatsAppOptOut(tenantId, '5511999998888');
    await prisma.appointment.create({
      data: {
        tenantId,
        date: TODAY,
        startMinutes: startMinutesFor(140),
        status: 'CONFIRMED',
        contactId,
      },
    });
    const before = sentMessages.length;
    const result = await processDueReminders(NOW);
    expect(result.sent).toBe(0);
    expect(sentMessages.length).toBe(before);
    // Limpa o opt-out para não contaminar outros testes.
    await prisma.marketingOptOut.deleteMany({ where: { tenantId } });
  });

  it('não envia para agendamento PENDING (empresa ainda não confirmou)', async () => {
    const pending = await prisma.appointment.create({
      data: {
        tenantId,
        date: TODAY,
        startMinutes: startMinutesFor(125),
        status: 'PENDING',
        contactId,
      },
    });
    const before = sentMessages.length;
    await processDueReminders(NOW);
    expect(sentMessages.length).toBe(before);
    const updated = await prisma.appointment.findUniqueOrThrow({
      where: { id: pending.id },
      select: { reminderSentMarkers: true },
    });
    expect(updated.reminderSentMarkers).toEqual([]);
  });
});
