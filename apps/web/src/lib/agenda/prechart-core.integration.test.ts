/**
 * Núcleo do pré-prontuário (out/2026) no banco REAL: criação idempotente
 * SÓ em agendamento da IA confirmado de verdade, status por dados
 * pendentes, revisão humana com QUEM/quando, isolamento por tenant e
 * refresh que avança DRAFT → PENDING_REVIEW sem regredir REVIEWED.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  computePreChartMissingFields,
  createPreChartForAppointment,
  getPreChartView,
  refreshPreChartMissingFields,
  reviewPreChart,
} from '@/lib/agenda/prechart-core';
import { updateAppointmentStatus } from '@/lib/agenda/scheduling-core';

const runId = randomUUID().slice(0, 8);

const tenantIds: string[] = [];
let tenantId = '';
let otherTenantId = '';
let contactId = '';
let contactWithoutDocId = '';
let reviewerId = '';
let startMinutes = 480;

async function createTenant(slug: string): Promise<string> {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `${slug}-${runId}`, name: `PreChart ${slug}`, planId: plan.id },
  });
  tenantIds.push(tenant.id);
  return tenant.id;
}

/** Agendamento da IA em slot próprio (o índice único parcial proíbe dois
 * CONFIRMADOS no mesmo slot do mesmo tenant). */
async function createAiAppointment(
  tenant: string,
  input: {
    status?: 'PENDING' | 'CONFIRMED' | 'CANCELLED';
    contactId?: string | null;
    serviceId?: string | null;
    origin?: 'AI' | 'PANEL';
    clientReason?: string | null;
    clientObservations?: string | null;
  },
): Promise<string> {
  startMinutes += 30;
  const row = await prisma.appointment.create({
    data: {
      tenantId: tenant,
      date: '2027-01-11',
      startMinutes,
      durationMinutes: 30,
      status: input.status ?? 'CONFIRMED',
      origin: input.origin ?? 'AI',
      ...(input.contactId ? { contactId: input.contactId } : {}),
      ...(input.serviceId ? { serviceId: input.serviceId } : {}),
      clientReason: input.clientReason ?? null,
      clientObservations: input.clientObservations ?? null,
    },
  });
  return row.id;
}

beforeAll(async () => {
  tenantId = await createTenant('prechart');
  otherTenantId = await createTenant('prechart-b');

  const [contact, contactWithoutDoc, reviewer, serviceDoc, servicePlain] = await Promise.all([
    prisma.contact.create({
      data: { tenantId, name: 'Ana Souza', phone: '5511999990001', document: '39053344705' },
    }),
    prisma.contact.create({
      data: { tenantId, name: 'Bruno Lima', phone: '5511999990002' },
    }),
    prisma.user.create({ data: { email: `prechart-${runId}@example.com`, name: 'Dra. Revisora' } }),
    prisma.service.create({
      data: { tenantId, name: 'Avaliação com documentação', requiresDocument: true },
    }),
    prisma.service.create({
      data: { tenantId, name: 'Consulta simples', requiresDocument: false },
    }),
  ]);
  contactId = contact.id;
  contactWithoutDocId = contactWithoutDoc.id;
  reviewerId = reviewer.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }); // cascade
  await prisma.user.deleteMany({ where: { id: reviewerId } });
});

describe('computePreChartMissingFields', () => {
  it('decide pelos dados PERSISTIDOS (nunca pela conversa)', () => {
    expect(
      computePreChartMissingFields({
        contactId: 'x',
        clientName: 'Ana',
        contactDocument: null,
        requiresDocument: true,
      }),
    ).toEqual(['cpf']);
    expect(
      computePreChartMissingFields({
        contactId: null,
        clientName: null,
        contactDocument: null,
        requiresDocument: false,
      }),
    ).toEqual(['contato', 'nome']);
    expect(
      computePreChartMissingFields({
        contactId: 'x',
        clientName: 'Ana',
        contactDocument: '39053344705',
        requiresDocument: true,
      }),
    ).toEqual([]);
  });
});

describe('createPreChartForAppointment (só nasce com confirmação REAL)', () => {
  it('agendamento da IA CONFIRMADO com serviço que exige CPF e contato sem CPF → DRAFT com [cpf]', async () => {
    const appointmentId = await createAiAppointment(tenantId, {
      contactId: contactWithoutDocId,
      serviceId: (
        await prisma.service.findFirstOrThrow({
          where: { tenantId, name: 'Avaliação com documentação' },
        })
      ).id,
      clientReason: 'Dor no dente há dois dias',
      clientObservations: 'Prefere horários de manhã',
    });

    const result = await createPreChartForAppointment(tenantId, appointmentId);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('esperado sucesso');
    expect(result.created).toBe(true);

    const view = await getPreChartView(tenantId, appointmentId);
    expect(view?.status).toBe('DRAFT');
    expect(view?.missingFields).toEqual(['cpf']);
    expect(view?.clientName).toBe('Bruno Lima');
    expect(view?.reason).toBe('Dor no dente há dois dias');
    expect(view?.clientObservations).toBe('Prefere horários de manhã');
  });

  it('contato completo sem exigência de documento → nasce PENDING_REVIEW (nada pendente)', async () => {
    const appointmentId = await createAiAppointment(tenantId, {
      contactId,
      serviceId: (
        await prisma.service.findFirstOrThrow({ where: { tenantId, name: 'Consulta simples' } })
      ).id,
    });
    const result = await createPreChartForAppointment(tenantId, appointmentId);
    expect(result.ok).toBe(true);
    const view = await getPreChartView(tenantId, appointmentId);
    expect(view?.status).toBe('PENDING_REVIEW');
    expect(view?.missingFields).toEqual([]);
  });

  it('idempotente: evento repetido (retry/duplo) devolve a MESMA linha, created:false', async () => {
    const appointmentId = await createAiAppointment(tenantId, { contactId });
    const first = await createPreChartForAppointment(tenantId, appointmentId);
    const second = await createPreChartForAppointment(tenantId, appointmentId);
    expect(first.ok).toBe(true);
    expect(second).toEqual({
      ok: true,
      preChartId: (first as { preChartId: string }).preChartId,
      created: false,
    });
    const count = await prisma.preChart.count({ where: { appointmentId } });
    expect(count).toBe(1);
  });

  it('PENDING → recusa (o hook só roda de novo na confirmação); CANCELLED → recusa', async () => {
    const pendingId = await createAiAppointment(tenantId, { status: 'PENDING', contactId });
    const pending = await createPreChartForAppointment(tenantId, pendingId);
    expect(pending).toEqual({ ok: false, error: 'agendamento pendente de confirmação' });
    expect(await prisma.preChart.count({ where: { appointmentId: pendingId } })).toBe(0);

    // Transição REAL da empresa → agora a criação é aceita.
    await updateAppointmentStatus(tenantId, pendingId, 'CONFIRMED', { actorSource: 'Painel' });
    const afterConfirm = await createPreChartForAppointment(tenantId, pendingId);
    expect(afterConfirm.ok).toBe(true);

    const cancelledId = await createAiAppointment(tenantId, { status: 'CANCELLED', contactId });
    expect(await createPreChartForAppointment(tenantId, cancelledId)).toEqual({
      ok: false,
      error: 'agendamento cancelado',
    });
  });

  it('agendamento MANUAL (painel) nunca gera pré-prontuário automático', async () => {
    const appointmentId = await createAiAppointment(tenantId, { origin: 'PANEL', contactId });
    expect(await createPreChartForAppointment(tenantId, appointmentId)).toEqual({
      ok: false,
      error: 'agendamento manual não gera pré-prontuário',
    });
  });

  it('isolamento: outro tenant não cria nem enxerga o pré-prontuário', async () => {
    const appointmentId = await createAiAppointment(tenantId, { contactId });
    await createPreChartForAppointment(tenantId, appointmentId);

    expect(await createPreChartForAppointment(otherTenantId, appointmentId)).toEqual({
      ok: false,
      error: 'agendamento não encontrado',
    });
    expect(await getPreChartView(otherTenantId, appointmentId)).toBeNull();
  });
});

describe('revisão humana (reviewPreChart)', () => {
  it('DRAFT → REVIEWED com QUEM e quando; repetido é idempotente; refresh não regride', async () => {
    const appointmentId = await createAiAppointment(tenantId, {
      contactId: contactWithoutDocId,
      serviceId: (
        await prisma.service.findFirstOrThrow({
          where: { tenantId, name: 'Avaliação com documentação' },
        })
      ).id,
    });
    await createPreChartForAppointment(tenantId, appointmentId);

    expect(await reviewPreChart(tenantId, appointmentId, reviewerId)).toEqual({ ok: true });
    let view = await getPreChartView(tenantId, appointmentId);
    expect(view?.status).toBe('REVIEWED');
    expect(view?.reviewedBy?.id).toBe(reviewerId);
    expect(view?.reviewedAt).not.toBeNull();

    // Idempotente + refresh NUNCA regride revisão (mesmo faltando CPF).
    expect(await reviewPreChart(tenantId, appointmentId, reviewerId)).toEqual({ ok: true });
    await refreshPreChartMissingFields(tenantId, appointmentId);
    view = await getPreChartView(tenantId, appointmentId);
    expect(view?.status).toBe('REVIEWED');
  });

  it('preencher o que faltava avança DRAFT → PENDING_REVIEW', async () => {
    const appointmentId = await createAiAppointment(tenantId, {
      contactId: contactWithoutDocId,
      serviceId: (
        await prisma.service.findFirstOrThrow({
          where: { tenantId, name: 'Avaliação com documentação' },
        })
      ).id,
    });
    await createPreChartForAppointment(tenantId, appointmentId);

    // O CPF entra no CONTATO (fonte única) — nunca no pré-prontuário.
    await prisma.contact.update({
      where: { id: contactWithoutDocId },
      data: { document: '11144477735' },
    });
    await refreshPreChartMissingFields(tenantId, appointmentId);

    const view = await getPreChartView(tenantId, appointmentId);
    expect(view?.status).toBe('PENDING_REVIEW');
    expect(view?.missingFields).toEqual([]);
    expect(view?.contact?.document).toBe('11144477735');
  });
});
