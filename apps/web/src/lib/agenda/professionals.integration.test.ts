/**
 * Profissionais da agenda (Feature 5) no banco REAL: cadastro com gate de
 * assinatura e limite do plano (contagem de ATIVOS), unicidade de nome,
 * vínculo de serviços validado por tenant, grades próprias com fallback
 * geral, bloqueios que não invalidam agendamentos, double-booking por
 * profissional, isolamento estrito entre tenants e desativação sem
 * perder histórico. `now` injetado mantém determinismo (hoje = Brasília).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  createProfessional,
  createProfessionalBlock,
  deleteProfessionalBlock,
  listProfessionalBlocks,
  listProfessionals,
  ProfessionalBlockError,
  ProfessionalLimitReachedError,
  ProfessionalNameTakenError,
  resolveProfessionalByName,
  updateProfessional,
} from '@/lib/agenda/professionals';
import { professionalPhotoFileName, saveProfessionalPhoto } from '@/lib/agenda/professional-photos';
import {
  addDaysToDate,
  bookAppointment,
  getAvailableSlots,
  getAvailabilityWindows,
  getBrazilDateParts,
  getUpcomingAppointments,
  saveAvailabilityWindows,
  saveProfessionalWindows,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';
import { NoActiveSubscriptionError } from '@/lib/subscription-core';

const runId = randomUUID().slice(0, 8);

/** PNG mínimo válido (magic bytes) para os testes de arquivo de foto. */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
]);

// "Agora" fixo: sábado 2026-01-10, 12:00 BRT (15:00 UTC).
const NOW = new Date('2026-01-10T15:00:00Z');
const SATURDAY = '2026-01-10';
const MONDAY = '2026-01-12';

// getUpcomingAppointments usa a data REAL de hoje — os testes de "futuro"
// precisam de datas a partir de hoje (não de 2026-01), senão o filtro
// `date >= hoje` descarta. Próxima segunda ESTRITAMENTE futura (Brasília).
const REAL_TODAY = getBrazilDateParts().date;
const daysUntilMonday = (1 - weekdayOfDate(REAL_TODAY) + 7) % 7 || 7;
const FUTURE_MONDAY = addDaysToDate(REAL_TODAY, daysUntilMonday);

// Grade GERAL: sábado 13:00–15:00 e segunda 08:00–10:00.
const GENERAL_WINDOWS = [
  { dayOfWeek: 6, startMinutes: 780, endMinutes: 900 },
  { dayOfWeek: 1, startMinutes: 480, endMinutes: 600 },
];

// Grade PRÓPRIA da Dra. Ana: segunda 09:00–10:00 (mais curta que a geral)
// e o mesmo sábado — o fallback geral só vale para quem NÃO tem grade.
const ANA_WINDOWS = [
  { dayOfWeek: 6, startMinutes: 780, endMinutes: 900 },
  { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 },
];

let tenantA = '';
let tenantB = '';
let tenantNoSubscription = '';
let tenantLimit = '';
let serviceConsultId = '';
let serviceLimpezaId = '';
let serviceTenantBId = '';
let anaId = '';
let betoId = '';

async function createTenantWithSubscription(slug: string): Promise<string> {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `${slug}-${runId}`, name: `Profissionais ${slug}`, planId: plan.id },
  });
  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: plan.id, status: 'ACTIVE' },
  });
  return tenant.id;
}

beforeAll(async () => {
  tenantA = await createTenantWithSubscription('prof-a');
  tenantB = await createTenantWithSubscription('prof-b');
  tenantNoSubscription = await createTenantWithSubscription('prof-sem-sub');
  tenantLimit = await createTenantWithSubscription('prof-limite');

  // Tenant sem assinatura: apaga a criada acima (o gate é o status).
  await prisma.subscription.deleteMany({ where: { tenantId: tenantNoSubscription } });

  serviceConsultId = (
    await prisma.service.create({
      data: { tenantId: tenantA, name: 'Consulta', sortOrder: 1 },
    })
  ).id;
  serviceLimpezaId = (
    await prisma.service.create({
      data: { tenantId: tenantA, name: 'Limpeza', sortOrder: 2 },
    })
  ).id;
  serviceTenantBId = (
    await prisma.service.create({
      data: { tenantId: tenantB, name: 'Consulta do B', sortOrder: 1 },
    })
  ).id;

  await saveAvailabilityWindows(tenantA, GENERAL_WINDOWS);

  // Só a Ana nasce no beforeAll: o teste de nome duplicado precisa de
  // vaga no limite do plano (STARTER = 2 ativos) para chegar ao P2002.
  const ana = await createProfessional(tenantA, {
    name: ' Dra. Ana ',
    role: ' Dentista ',
    serviceLinks: [
      { serviceId: serviceConsultId },
      { serviceId: serviceTenantBId }, // o do B deve ser descartado
    ],
  });
  anaId = ana.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({
    where: { id: { in: [tenantA, tenantB, tenantNoSubscription, tenantLimit] } },
  }); // cascade limpa tudo
  await prisma.$disconnect();
});

describe('cadastro de profissionais', () => {
  it('cria ATIVO com nome/cargo aparados e vincula SÓ serviços do tenant', async () => {
    const ana = await listProfessionals(tenantA).then((rows) =>
      rows.find((row) => row.id === anaId),
    );
    expect(ana?.name).toBe('Dra. Ana');
    expect(ana?.role).toBe('Dentista');
    expect(ana?.active).toBe(true);
    expect(ana?.services.map((service) => service.name)).toEqual(['Consulta']);
  });

  it('nome duplicado no mesmo tenant → erro amigável (P2002)', async () => {
    // Antes de criar o Beto (2º ativo) — com o limite estourado o gate do
    // plano responderia antes da unicidade.
    await expect(createProfessional(tenantA, { name: 'Dra. Ana' })).rejects.toBeInstanceOf(
      ProfessionalNameTakenError,
    );
    // Nome igual em OUTRO tenant é permitido (unicidade é por tenant).
    await expect(createProfessional(tenantB, { name: 'Dra. Ana' })).resolves.toMatchObject({
      name: 'Dra. Ana',
    });

    // Beto nasce aqui: os testes seguintes (grades/agendamentos) usam.
    betoId = (await createProfessional(tenantA, { name: 'Beto' })).id;
  });

  it('sem assinatura ativa → NoActiveSubscriptionError (gate central)', async () => {
    await expect(createProfessional(tenantNoSubscription, { name: 'Zeca' })).rejects.toBeInstanceOf(
      NoActiveSubscriptionError,
    );
  });

  it('limite do plano conta ATIVOS; desativar libera vaga; reativar além do limite recusa', async () => {
    // STARTER permite 2 profissionais ativos (seed).
    await createProfessional(tenantLimit, { name: 'Um' });
    await createProfessional(tenantLimit, { name: 'Dois' });
    await expect(createProfessional(tenantLimit, { name: 'Três' })).rejects.toBeInstanceOf(
      ProfessionalLimitReachedError,
    );

    const dois = await resolveProfessionalByName(tenantLimit, 'Dois');
    await updateProfessional(tenantLimit, dois!.id, { active: false });
    const tres = await createProfessional(tenantLimit, { name: 'Três' }); // vaga liberada
    await expect(
      updateProfessional(tenantLimit, dois!.id, { active: true }),
    ).rejects.toBeInstanceOf(ProfessionalLimitReachedError);

    // Limpeza local para não vazar para outros testes do arquivo.
    await updateProfessional(tenantLimit, tres.id, { active: false });
  });

  it('update: edita campos, substitui vínculos e NÃO acha id de outro tenant', async () => {
    const updated = await updateProfessional(tenantA, anaId, {
      role: 'Ortodontista',
      serviceLinks: [
        { serviceId: serviceConsultId, durationMinutes: 60, priceCents: 20000 },
        { serviceId: serviceLimpezaId },
      ],
    });
    expect(updated?.role).toBe('Ortodontista');
    expect(updated?.services.map((service) => service.id).sort()).toEqual(
      [serviceConsultId, serviceLimpezaId].sort(),
    );
    // Override do vínculo gravado só no vínculo da Consulta.
    const consulta = updated?.services.find((service) => service.id === serviceConsultId);
    expect(consulta?.durationMinutes).toBe(60);
    expect(consulta?.priceCents).toBe(20000);
    const limpeza = updated?.services.find((service) => service.id === serviceLimpezaId);
    expect(limpeza?.durationMinutes).toBeNull();

    // id válido de OUTRO tenant → null (anti-IDOR no where tenantId).
    await expect(updateProfessional(tenantB, anaId, { role: 'X' })).resolves.toBeNull();

    // Restaura o vínculo original (só Consulta) para os testes seguintes.
    await updateProfessional(tenantA, anaId, { serviceLinks: [{ serviceId: serviceConsultId }] });
  });

  it('listProfessionals esconde inativos por padrão; includeInactive mostra', async () => {
    // STARTER tem 2 ativos (Ana e Beto) — desativa o Beto para ter vaga,
    // cria a temporária e desativa; reativa o Beto no fim.
    await updateProfessional(tenantA, betoId, { active: false });
    const temp = await createProfessional(tenantA, { name: 'Temporária' });
    await updateProfessional(tenantA, temp.id, { active: false });

    expect((await listProfessionals(tenantA)).some((row) => row.id === temp.id)).toBe(false);
    expect(
      (await listProfessionals(tenantA, { includeInactive: true })).some(
        (row) => row.id === temp.id,
      ),
    ).toBe(true);

    await updateProfessional(tenantA, betoId, { active: true });
  });
});

describe('grades por profissional', () => {
  it('grade própria substitui a geral; sem grade própria cai no fallback geral', async () => {
    await saveProfessionalWindows(tenantA, anaId, ANA_WINDOWS);

    // Lidas ordenadas por dia da semana (segunda antes do sábado).
    expect(await getAvailabilityWindows(tenantA, anaId)).toEqual([
      { dayOfWeek: 1, startMinutes: 540, endMinutes: 600 },
      { dayOfWeek: 6, startMinutes: 780, endMinutes: 900 },
    ]);
    // Beto não tem grade própria → a geral vale para ele.
    expect(await getAvailabilityWindows(tenantA, betoId)).toEqual([
      { dayOfWeek: 1, startMinutes: 480, endMinutes: 600 },
      { dayOfWeek: 6, startMinutes: 780, endMinutes: 900 },
    ]);
    // A grade geral do tenant segue intacta (ordenada por dia da semana).
    expect(await getAvailabilityWindows(tenantA)).toEqual([
      { dayOfWeek: 1, startMinutes: 480, endMinutes: 600 },
      { dayOfWeek: 6, startMinutes: 780, endMinutes: 900 },
    ]);

    // Ana na segunda: só 09:00–10:00 (grade própria), não 08:00.
    expect(await getAvailableSlots(tenantA, MONDAY, { professionalId: anaId, now: NOW })).toEqual([
      '09:00',
      '09:30',
    ]);
    // Beto na segunda: 08:00–10:00 (fallback geral).
    expect(await getAvailableSlots(tenantA, MONDAY, { professionalId: betoId, now: NOW })).toEqual([
      '08:00',
      '08:30',
      '09:00',
      '09:30',
    ]);
  });

  it('salvar grade com id de profissional de OUTRO tenant é recusado', async () => {
    await expect(saveProfessionalWindows(tenantB, anaId, ANA_WINDOWS)).rejects.toThrow(
      'Profissional não encontrado.',
    );
    // Nenhuma janela órfã foi criada no tenant B.
    const orphan = await prisma.availabilityWindow.count({
      where: { tenantId: tenantB, professionalId: anaId },
    });
    expect(orphan).toBe(0);
  });
});

describe('bloqueios (pausas/férias)', () => {
  it('dia inteiro bloqueia todos os slots do profissional e apagar libera', async () => {
    const before = await getAvailableSlots(tenantA, SATURDAY, {
      professionalId: anaId,
      now: NOW,
    });
    expect(before).toEqual(['13:00', '13:30', '14:00', '14:30']);

    const block = await createProfessionalBlock(tenantA, anaId, {
      date: SATURDAY,
      startMinutes: null,
      endMinutes: null,
      reason: 'Férias',
    });
    expect(await getAvailableSlots(tenantA, SATURDAY, { professionalId: anaId, now: NOW })).toEqual(
      [],
    );
    // A agenda de OUTROS profissionais não é afetada.
    expect(
      await getAvailableSlots(tenantA, SATURDAY, { professionalId: betoId, now: NOW }),
    ).toEqual(['13:00', '13:30', '14:00', '14:30']);

    expect(await deleteProfessionalBlock(tenantA, anaId, block.id)).toBe(true);
    expect(await getAvailableSlots(tenantA, SATURDAY, { professionalId: anaId, now: NOW })).toEqual(
      before,
    );
  });

  it('faixa parcial bloqueia só os slots contidos; lista ordena por data/hora', async () => {
    await createProfessionalBlock(tenantA, betoId, {
      date: MONDAY,
      startMinutes: 540,
      endMinutes: 600,
      reason: 'Pausa',
    });
    expect(await getAvailableSlots(tenantA, MONDAY, { professionalId: betoId, now: NOW })).toEqual([
      '08:00',
      '08:30',
    ]);

    const blocks = await listProfessionalBlocks(tenantA, betoId);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      date: MONDAY,
      startMinutes: 540,
      endMinutes: 600,
      reason: 'Pausa',
    });
    await deleteProfessionalBlock(tenantA, betoId, blocks[0]!.id);
  });

  it('apagar bloqueio de outro tenant ou profissional → false', async () => {
    const block = await createProfessionalBlock(tenantA, anaId, {
      date: addDaysToDate(SATURDAY, 7),
      startMinutes: null,
      endMinutes: null,
    });
    expect(await deleteProfessionalBlock(tenantB, anaId, block.id)).toBe(false);
    expect(await deleteProfessionalBlock(tenantA, betoId, block.id)).toBe(false);
    await deleteProfessionalBlock(tenantA, anaId, block.id);
  });

  it('bloquear faixa com agendamento JÁ MARCADO é recusado (não invalida o cliente)', async () => {
    // Data futura de verdade (upcoming filtra por hoje real) — segunda
    // 09:00 cai na grade própria da Ana.
    const booked = await bookAppointment(tenantA, {
      date: FUTURE_MONDAY,
      time: '09:00',
      professionalId: anaId,
      clientName: 'Paciente',
    });
    expect(booked.ok).toBe(true);

    await expect(
      createProfessionalBlock(tenantA, anaId, {
        date: FUTURE_MONDAY,
        startMinutes: 510,
        endMinutes: 600,
      }),
    ).rejects.toBeInstanceOf(ProfessionalBlockError);
  });
});

describe('agendamento por profissional', () => {
  it('dois profissionais ocupam o MESMO slot; o mesmo profissional não', async () => {
    const ana = await bookAppointment(
      tenantA,
      { date: SATURDAY, time: '13:00', professionalId: anaId },
      NOW,
    );
    expect(ana.ok).toBe(true);
    const beto = await bookAppointment(
      tenantA,
      { date: SATURDAY, time: '13:00', professionalId: betoId },
      NOW,
    );
    expect(beto.ok).toBe(true);

    const duplicado = await bookAppointment(
      tenantA,
      { date: SATURDAY, time: '13:00', professionalId: anaId },
      NOW,
    );
    // Sequencial: a pré-checagem vê o primeiro JÁ gravado.
    expect(duplicado).toEqual({ ok: false, error: 'esse horário não está disponível' });
  });

  it('tenant com profissionais ATIVOS exige informar qual vai atender', async () => {
    const geral = await bookAppointment(tenantA, { date: SATURDAY, time: '13:30' }, NOW);
    expect(geral).toEqual({
      ok: false,
      error: 'esta empresa atende por profissionais — informe qual profissional vai atender',
    });
  });

  it('profissional com serviços vinculados só atende os VINCULADOS', async () => {
    const errado = await bookAppointment(
      tenantA,
      { date: SATURDAY, time: '13:30', professionalId: anaId, serviceId: serviceLimpezaId },
      NOW,
    );
    expect(errado).toEqual({
      ok: false,
      error: 'esse serviço não é atendido por este profissional',
    });

    const certo = await bookAppointment(
      tenantA,
      { date: SATURDAY, time: '13:30', professionalId: anaId, serviceId: serviceConsultId },
      NOW,
    );
    expect(certo.ok).toBe(true);

    // Sem vínculos de serviço, atende QUALQUER serviço (regra antiga).
    const betoSemVinculo = await bookAppointment(
      tenantA,
      { date: SATURDAY, time: '14:00', professionalId: betoId, serviceId: serviceLimpezaId },
      NOW,
    );
    expect(betoSemVinculo.ok).toBe(true);
  });

  it('desativar para de oferecer/agendar mas preserva histórico; reativar volta', async () => {
    await updateProfessional(tenantA, anaId, { active: false });
    expect(await resolveProfessionalByName(tenantA, 'Ana')).toBeNull();

    const booked = await bookAppointment(
      tenantA,
      { date: SATURDAY, time: '14:00', professionalId: anaId },
      NOW,
    );
    expect(booked).toEqual({ ok: false, error: 'profissional não encontrado ou inativo' });

    // Histórico preservado: o agendamento da segunda futura 09:00 continua lá.
    const upcoming = await getUpcomingAppointments(tenantA);
    expect(upcoming.some((row) => row.date === FUTURE_MONDAY && row.startMinutes === 540)).toBe(
      true,
    );

    await updateProfessional(tenantA, anaId, { active: true });
    expect((await resolveProfessionalByName(tenantA, 'Ana'))?.id).toBe(anaId);
  });

  it('upcoming expõe o nome do profissional e a notificação também o cita', async () => {
    const upcoming = await getUpcomingAppointments(tenantA);
    const mondayNine = upcoming.find(
      (row) => row.date === FUTURE_MONDAY && row.startMinutes === 540,
    );
    expect(mondayNine?.professionalName).toBe('Dra. Ana');

    // Alguma notificação de agendamento cita a profissional (a mais
    // recente pode ser de outro profissional — busca por conteúdo).
    const notification = await prisma.notification.findFirst({
      where: {
        tenantId: tenantA,
        kind: 'APPOINTMENT_BOOKED',
        appointmentId: { not: null },
        body: { contains: 'Dra. Ana' },
      },
    });
    expect(notification).not.toBeNull();
  });
});

describe('isolamento entre tenants', () => {
  it('agendamento com serviço de OUTRO tenant é recusado no núcleo (anti-IDOR)', async () => {
    // Defesa em profundidade: a action do painel checa, mas o núcleo
    // compartilhado com o worker de IA nunca pode gravar vínculo
    // cross-tenant — nem no caminho sem profissional.
    const foreign = await bookAppointment(
      tenantA,
      { date: SATURDAY, time: '14:30', serviceId: serviceTenantBId },
      NOW,
    );
    expect(foreign).toEqual({ ok: false, error: 'esse serviço não pertence à sua empresa' });

    const orphan = await prisma.appointment.findFirst({
      where: { tenantId: tenantA, serviceId: serviceTenantBId },
    });
    expect(orphan).toBeNull();
  });

  it('profissional do tenant A é invisível e inutilizável no tenant B', async () => {
    // O B tem a PRÓPRIA "Dra. Ana" (criada no teste de unicidade) — a
    // resolução no B nunca devolve a profissional do A.
    const resolvedInB = await resolveProfessionalByName(tenantB, 'Dra. Ana');
    expect(resolvedInB?.id).not.toBe(anaId);
    expect(await resolveProfessionalByName(tenantB, 'Beto')).toBeNull();
    expect(await listProfessionals(tenantB).then((rows) => rows.map((row) => row.name))).toEqual([
      'Dra. Ana', // a Dra. Ana do PRÓPRIO tenant B
    ]);

    const booked = await bookAppointment(
      tenantB,
      { date: SATURDAY, time: '13:00', professionalId: anaId },
      NOW,
    );
    expect(booked).toEqual({ ok: false, error: 'profissional não encontrado ou inativo' });

    await expect(
      createProfessionalBlock(tenantB, anaId, {
        date: SATURDAY,
        startMinutes: null,
        endMinutes: null,
      }),
    ).rejects.toBeInstanceOf(ProfessionalBlockError);

    const bloqueios = await prisma.professionalBlock.count({ where: { tenantId: tenantB } });
    expect(bloqueios).toBe(0);
  });
});

describe('fotos de profissionais (avatarUrl + avatarType)', () => {
  it('grava o par (url, tipo) no cadastro e mantém a foto em updates de outros campos', async () => {
    const uploadUrl = `/uploads/professionals/${tenantB}/33333333-3333-4333-8333-333333333333.png`;
    const criado = await createProfessional(tenantB, {
      name: 'Foto Beto',
      avatarUrl: uploadUrl,
      avatarType: 'UPLOAD',
    });
    expect(criado.avatarUrl).toBe(uploadUrl);
    expect(criado.avatarType).toBe('UPLOAD');

    // Regressão real (out/2026): o formulário de ATIVAR/DESATIVAR não
    // envia campos de foto — um update desses zerava o avatarType e a
    // foto por upload virava "link" quebrado (nunca mais editável).
    const toggled = await updateProfessional(tenantB, criado.id, { active: false });
    expect(toggled?.avatarUrl).toBe(uploadUrl);
    expect(toggled?.avatarType).toBe('UPLOAD');

    // URL vazia remove a foto E o tipo; nome/cargo ficam intactos.
    const semFoto = await updateProfessional(tenantB, criado.id, {
      avatarUrl: '',
      avatarType: null,
    });
    expect(semFoto?.name).toBe('Foto Beto');
    expect(semFoto?.avatarUrl).toBeNull();
    expect(semFoto?.avatarType).toBeNull();
  });

  it('substituir foto por upload apaga o arquivo ANTIGO só DEPOIS do update', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'professional-photo-integration-'));
    process.env.PROFESSIONAL_PHOTO_UPLOAD_DIR = dir;
    try {
      const primeira = await saveProfessionalPhoto(tenantB, PNG_BYTES, 'image/png');
      const segunda = await saveProfessionalPhoto(tenantB, PNG_BYTES, 'image/png');
      const criado = await createProfessional(tenantB, {
        name: 'Foto File Beto',
        avatarUrl: primeira.url,
        avatarType: 'UPLOAD',
      });

      // Arquivo novo ainda não confirmado no banco: atualizar para OUTRA
      // foto apaga SÓ o arquivo antigo — o novo (órfão) fica no disco.
      await updateProfessional(tenantB, criado.id, {
        avatarUrl: segunda.url,
        avatarType: 'UPLOAD',
      });
      await expect(
        stat(path.join(dir, tenantB, professionalPhotoFileName(primeira.url, tenantB)!)),
      ).rejects.toThrow(); // antigo saiu
      await expect(
        stat(path.join(dir, tenantB, professionalPhotoFileName(segunda.url, tenantB)!)),
      ).resolves.toBeTruthy(); // novo ficou

      // Remover a foto (URL vazia) também apaga o arquivo vigente.
      await updateProfessional(tenantB, criado.id, { avatarUrl: '', avatarType: null });
      await expect(
        stat(path.join(dir, tenantB, professionalPhotoFileName(segunda.url, tenantB)!)),
      ).rejects.toThrow();
    } finally {
      delete process.env.PROFESSIONAL_PHOTO_UPLOAD_DIR;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
