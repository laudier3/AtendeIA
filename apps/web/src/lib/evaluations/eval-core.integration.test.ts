/**
 * Núcleo de avaliações (spec de evolução §4) no banco REAL: convite
 * idempotente por dedupeKey, flag de configuração desliga o pedido,
 * resposta grava/edita conforme evalAllowEdit (nunca duplica linha),
 * captura de nota determinística ^[1-5]$ só de convite PERGUNTADO,
 * convite sem resposta nunca vira nota, e comentário só anexa a nota
 * existente (nunca cria avaliação inventada).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import { captureRatingAnswer, extractRatingAnswer } from '@/lib/evaluations/capture-rating';
import {
  createEvaluationInvite,
  evaluationAskText,
  evaluationDedupeKey,
  evaluationEditAllowed,
  findPendingRatingInvite,
  findUnsentInvites,
  getAiServiceEvaluationEligibility,
  markInviteSent,
  recordEvaluationAnswer,
  saveEvaluationComment,
  type EvaluationInviteRow,
} from '@/lib/evaluations/eval-core';

const runId = randomUUID().slice(0, 8);

let tenantId = '';
let tenantNoBookingEval = '';
let contactId = '';
let conversationId = '';
let conversation2Id = '';
let appointmentId = '';
const createdUsers: string[] = [];

async function createTenant(slug: string): Promise<string> {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `${slug}-${runId}`, name: `Avaliações ${slug}`, planId: plan.id },
  });
  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: plan.id, status: 'ACTIVE' },
  });
  return tenant.id;
}

/** Linha de convite no formato estrutural usado pelo núcleo. */
async function fetchInvite(inviteId: string): Promise<EvaluationInviteRow> {
  const row = await prisma.evaluationInvite.findUniqueOrThrow({
    where: { id: inviteId },
    select: {
      id: true,
      tenantId: true,
      dedupeKey: true,
      type: true,
      channel: true,
      conversationId: true,
      appointmentId: true,
      contactId: true,
      professionalId: true,
      serviceId: true,
      status: true,
      evaluationId: true,
      invitedAt: true,
      respondedAt: true,
      sentAt: true,
    },
  });
  return row;
}

beforeAll(async () => {
  tenantId = await createTenant('eval');
  tenantNoBookingEval = await createTenant('eval-flag');

  const contact = await prisma.contact.create({
    data: { tenantId, name: 'Cliente Avalia', phone: '5511987654321', type: 'LEAD' },
  });
  contactId = contact.id;
  const conversation = await prisma.conversation.create({
    data: { tenantId, contactId, status: 'OPEN' },
  });
  conversationId = conversation.id;
  const conversation2 = await prisma.conversation.create({
    data: { tenantId, contactId, status: 'RESOLVED' },
  });
  conversation2Id = conversation2.id;

  const appointment = await prisma.appointment.create({
    data: { tenantId, date: '2026-11-02', startMinutes: 540, durationMinutes: 60 },
  });
  appointmentId = appointment.id;
});

afterAll(async () => {
  // Cascade do Tenant limpa contato/conversa/agendamento/convites/notas.
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, tenantNoBookingEval] } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
});

describe('convite de avaliação (idempotência e configuração)', () => {
  it('dedupeKey determinística por tipo de evento', () => {
    expect(evaluationDedupeKey({ tenantId, type: 'AI_SERVICE', conversationId })).toBe(
      `conv:${conversationId}:ai`,
    );
    expect(evaluationDedupeKey({ tenantId, type: 'BOOKING', appointmentId })).toBe(
      `appt:${appointmentId}:booking`,
    );
    expect(evaluationDedupeKey({ tenantId, type: 'SERVICE', appointmentId })).toBe(
      `appt:${appointmentId}:service`,
    );
    // Sem a referência que o tipo exige não há evento a avaliar.
    expect(evaluationDedupeKey({ tenantId, type: 'BOOKING' })).toBeNull();
    expect(evaluationDedupeKey({ tenantId, type: 'AI_SERVICE' })).toBeNull();
  });

  it('evento repetido (retry/IA insistindo) devolve o MESMO convite, created:false', async () => {
    const first = await createEvaluationInvite({ tenantId, type: 'AI_SERVICE', conversationId });
    expect(first).not.toBeNull();
    expect(first?.created).toBe(true);

    const second = await createEvaluationInvite({ tenantId, type: 'AI_SERVICE', conversationId });
    expect(second).toEqual({ inviteId: first?.inviteId, created: false });

    const count = await prisma.evaluationInvite.count({
      where: { tenantId, dedupeKey: `conv:${conversationId}:ai` },
    });
    expect(count).toBe(1);
  });

  it('tipo desativado nas configurações → null (a IA nunca pergunta)', async () => {
    // Tenant com evalAfterBooking = false (os outros flags seguem default).
    await prisma.agendaSettings.create({
      data: { tenantId: tenantNoBookingEval, evalAfterBooking: false },
    });
    const appointmentB = await prisma.appointment.create({
      data: { tenantId: tenantNoBookingEval, date: '2026-11-03', startMinutes: 540 },
    });

    expect(
      await createEvaluationInvite({
        tenantId: tenantNoBookingEval,
        type: 'BOOKING',
        appointmentId: appointmentB.id,
      }),
    ).toBeNull();
    // Mesmo evento de OUTRO tipo continua permitido (flag independente).
    expect(
      await createEvaluationInvite({
        tenantId: tenantNoBookingEval,
        type: 'SERVICE',
        appointmentId: appointmentB.id,
      }),
    ).not.toBeNull();
  });
});

describe('resposta de nota (recordEvaluationAnswer)', () => {
  it('convite PENDING → grava a nota e marca ANSWERED (transação)', async () => {
    const created = await createEvaluationInvite({
      tenantId,
      type: 'BOOKING',
      appointmentId,
    });
    const invite = await fetchInvite(created!.inviteId);

    expect(await recordEvaluationAnswer({ tenantId, invite, rating: 5 })).toBe('recorded');

    const after = await fetchInvite(invite.id);
    expect(after.status).toBe('ANSWERED');
    expect(after.respondedAt).not.toBeNull();
    const evaluation = await prisma.evaluation.findUniqueOrThrow({
      where: { id: after.evaluationId ?? '' },
    });
    expect(evaluation.rating).toBe(5);
    expect(evaluation.dedupeKey).toBe(`appt:${appointmentId}:booking`);
  });

  it('reesposta com evalAllowEdit (default true) → ATUALIZA a mesma linha', async () => {
    const invite = await fetchInvite(
      (
        await prisma.evaluationInvite.findFirstOrThrow({
          where: { tenantId, dedupeKey: `appt:${appointmentId}:booking` },
        })
      ).id,
    );

    expect(await recordEvaluationAnswer({ tenantId, invite, rating: 2 })).toBe('edited');

    const after = await fetchInvite(invite.id);
    const evaluation = await prisma.evaluation.findUniqueOrThrow({
      where: { id: after.evaluationId ?? '' },
    });
    expect(evaluation.rating).toBe(2);
    // Nunca duplica: a dedupeKey única continua com UMA linha.
    const count = await prisma.evaluation.count({
      where: { tenantId, dedupeKey: `appt:${appointmentId}:booking` },
    });
    expect(count).toBe(1);
  });

  it('reesposta com evalAllowEdit = false → already-answered, nota intacta', async () => {
    await prisma.agendaSettings.create({
      data: { tenantId, evalAllowEdit: false },
    });
    const invite = await fetchInvite(
      (
        await prisma.evaluationInvite.findFirstOrThrow({
          where: { tenantId, dedupeKey: `appt:${appointmentId}:booking` },
        })
      ).id,
    );

    expect(await recordEvaluationAnswer({ tenantId, invite, rating: 5 })).toBe('already-answered');
    expect(await evaluationEditAllowed(tenantId)).toBe(false);

    const evaluation = await prisma.evaluation.findUniqueOrThrow({
      where: { id: invite.evaluationId ?? '' },
    });
    expect(evaluation.rating).toBe(2); // a nota de cima segue intacta
    // Devolve a flag para os demais testes.
    await prisma.agendaSettings.delete({ where: { tenantId } });
    expect(await evaluationEditAllowed(tenantId)).toBe(true);
  });
});

describe('captura de nota no WhatsApp (determinística, sem LLM)', () => {
  it('extrai nota SÓ de mensagem isolada "1"–"5"', () => {
    expect(extractRatingAnswer('4')).toBe(4);
    expect(extractRatingAnswer(' 3 ')).toBe(3);
    expect(extractRatingAnswer('1')).toBe(1);
    expect(extractRatingAnswer('5')).toBe(5);
    expect(extractRatingAnswer('4,5')).toBeNull();
    expect(extractRatingAnswer('five')).toBeNull();
    expect(extractRatingAnswer('nota 4')).toBeNull();
    expect(extractRatingAnswer('')).toBeNull();
  });

  it('nota com convite PERGUNTADO → grava e agradece; sem convite → null', async () => {
    const created = await createEvaluationInvite({
      tenantId,
      type: 'AI_SERVICE',
      conversationId: conversation2Id,
    });
    await markInviteSent(created!.inviteId);

    const captured = await captureRatingAnswer({
      tenantId,
      conversationId: conversation2Id,
      body: '4',
    });
    expect(captured).not.toBeNull();
    expect(captured?.rating).toBe(4);
    expect(captured?.outcome).toBe('recorded');
    expect(captured?.reply).toContain('Obrigado pela avaliação');

    const invite = await fetchInvite(created!.inviteId);
    expect(invite.status).toBe('ANSWERED');

    // Outra nota sem convite pendente → segue o fluxo normal (null).
    expect(await captureRatingAnswer({ tenantId, conversationId, body: '5' })).toBeNull();
  });

  it('convite criado mas NÃO perguntado não aceita resposta; pergunta abre a captura', async () => {
    const created = await createEvaluationInvite({
      tenantId,
      type: 'AI_SERVICE',
      conversationId,
    });
    // Ainda sem sentAt: a captura NÃO aceita (nunca se responde o que não
    // foi perguntado) — o convite aparece como não enviado.
    expect(await findPendingRatingInvite(tenantId, conversationId)).toBeNull();
    const unsent = await findUnsentInvites(tenantId, conversationId);
    expect(unsent.some((row) => row.id === created?.inviteId)).toBe(true);
    expect(await captureRatingAnswer({ tenantId, conversationId, body: '3' })).toBeNull();

    await markInviteSent(created!.inviteId);
    expect((await findPendingRatingInvite(tenantId, conversationId))?.id).toBe(created?.inviteId);
    const captured = await captureRatingAnswer({
      tenantId,
      conversationId,
      body: '3',
    });
    expect(captured?.rating).toBe(3);
  });

  it('texto da pergunta adaptado ao contexto (SERVICE com profissional, serviço)', () => {
    expect(evaluationAskText('SERVICE', { professionalName: 'Dra. Ana' })).toContain('Dra. Ana');
    expect(evaluationAskText('BOOKING', { serviceName: 'Corte' })).toContain('Corte');
    expect(evaluationAskText('AI_SERVICE')).toContain('1 a 5');
  });
});

describe('comentário do cliente (nunca cria nota inventada)', () => {
  it('sem avaliação na conversa → no-evaluation; com nota → saved; repetido → already-commented', async () => {
    // Conversa sem nenhuma nota ainda.
    expect(
      await saveEvaluationComment({
        tenantId,
        conversationId: '00000000-0000-0000-0000-000000000000',
        comment: 'Gostei muito!',
      }),
    ).toBe('no-evaluation');

    // A conversa 2 JÁ tem nota (capturada acima) → anexa o comentário.
    expect(
      await saveEvaluationComment({
        tenantId,
        conversationId: conversation2Id,
        comment: 'Atendimento ótimo, rápido.',
      }),
    ).toBe('saved');
    const evaluation = await prisma.evaluation.findFirstOrThrow({
      where: { tenantId, conversationId: conversation2Id },
      orderBy: { createdAt: 'desc' },
    });
    expect(evaluation.comment).toBe('Atendimento ótimo, rápido.');

    // Segundo comentário não sobrescreve o primeiro.
    expect(
      await saveEvaluationComment({
        tenantId,
        conversationId: conversation2Id,
        comment: 'Outro comentário.',
      }),
    ).toBe('already-commented');
  });
});

describe('elegibilidade da avaliação de atendimento (backend decide pelo estado persistido)', () => {
  // Cada agendamento ganha um slot próprio (o índice único parcial
  // proíbe dois CONFIRMADOS no mesmo slot do mesmo tenant).
  let startMinutes = 480;

  async function freshConversation(): Promise<string> {
    const conversation = await prisma.conversation.create({
      data: { tenantId, contactId, status: 'OPEN' },
    });
    return conversation.id;
  }

  async function createAppointment(
    conversationId: string,
    status: 'CONFIRMED' | 'PENDING' | 'CANCELLED',
  ): Promise<void> {
    startMinutes += 30;
    await prisma.appointment.create({
      data: {
        tenantId,
        conversationId,
        date: '2026-12-07',
        startMinutes,
        durationMinutes: 30,
        status,
      },
    });
  }

  it('permite quando a conversa não tem agendamento (atendimento comum)', async () => {
    const conversation = await freshConversation();
    expect(await getAiServiceEvaluationEligibility(tenantId, conversation)).toEqual({
      eligible: true,
    });
  });

  it('recusa enquanto houver agendamento PENDING vivo (aguardando confirmação da empresa)', async () => {
    const conversation = await freshConversation();
    await createAppointment(conversation, 'CONFIRMED');
    await createAppointment(conversation, 'PENDING');
    expect(await getAiServiceEvaluationEligibility(tenantId, conversation)).toEqual({
      eligible: false,
      reason: 'pending-appointment',
    });
  });

  it('permite com agendamento confirmado de verdade', async () => {
    const conversation = await freshConversation();
    await createAppointment(conversation, 'CONFIRMED');
    expect(await getAiServiceEvaluationEligibility(tenantId, conversation)).toEqual({
      eligible: true,
    });
  });

  it('recusa quando o único agendamento foi cancelado ANTES de confirmar', async () => {
    const conversation = await freshConversation();
    await createAppointment(conversation, 'CANCELLED');
    expect(await getAiServiceEvaluationEligibility(tenantId, conversation)).toEqual({
      eligible: false,
      reason: 'canceled-before-confirmation',
    });
  });

  it('permite quando o cancelamento veio DEPOIS de uma confirmação real', async () => {
    const conversation = await freshConversation();
    await createAppointment(conversation, 'CONFIRMED');
    await createAppointment(conversation, 'CANCELLED');
    expect(await getAiServiceEvaluationEligibility(tenantId, conversation)).toEqual({
      eligible: true,
    });
  });
});
