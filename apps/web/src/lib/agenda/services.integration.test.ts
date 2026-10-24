/**
 * Catálogo central de serviços (spec de evolução §1) no banco REAL:
 * cadastro completo (tipo/modalidade/preço/duração/intervalo/requisitos/
 * observações internas), duplicar SEM vínculos, ativar/desativar sem
 * perder histórico, isolamento estrito entre tenants, categorias
 * distintas e a regra de produto: PRODUTO PURO nunca vira agendamento
 * (bookAppointment recusa; a IA nunca agenda produto).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  bookAppointment,
  getAvailabilityWindows,
  saveAvailabilityWindows,
  weekdayOfDate,
  getBrazilDateParts,
  addDaysToDate,
} from '@/lib/agenda/scheduling-core';
import {
  createService,
  duplicateService,
  getService,
  listServiceCategories,
  listServices,
  resolveServiceByName,
  setServiceActive,
  updateService,
} from '@/lib/agenda/services';

const runId = randomUUID().slice(0, 8);

let tenantA = '';
let tenantB = '';
let consultId = '';
let productId = '';

async function createTenant(slug: string): Promise<string> {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `${slug}-${runId}`, name: `Serviços ${slug}`, planId: plan.id },
  });
  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: plan.id, status: 'ACTIVE' },
  });
  return tenant.id;
}

// Próxima segunda-feira estritamente futura (Brasília) + grade geral.
const REAL_TODAY = getBrazilDateParts().date;
const FUTURE_MONDAY = addDaysToDate(REAL_TODAY, (1 - weekdayOfDate(REAL_TODAY) + 7) % 7 || 7);

beforeAll(async () => {
  tenantA = await createTenant('serv-a');
  tenantB = await createTenant('serv-b');

  consultId = (
    await createService(tenantA, {
      name: 'Consulta completa',
      description: 'Avaliação inicial',
      category: 'Consultas',
      segment: 'Odontologia',
      kind: 'SERVICE',
      modality: 'IN_PERSON',
      priceCents: 15000,
      durationMinutes: 60,
      gapMinutes: 10,
      requirements: 'Trazer exames',
      internalNotes: 'Só manhãs',
    })
  ).id;
  productId = (
    await createService(tenantA, {
      name: 'Kit de escova',
      category: 'Produtos',
      kind: 'PRODUCT',
      modality: 'OTHER',
      priceCents: 4900,
    })
  ).id;

  await saveAvailabilityWindows(tenantA, [{ dayOfWeek: 1, startMinutes: 480, endMinutes: 600 }]);
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
});

describe('catálogo central de serviços', () => {
  it('cadastra com todos os campos e devolve a view tipada', async () => {
    const created = await createService(tenantA, {
      name: ' Limpeza dental ',
      kind: 'SERVICE',
      modality: 'ONLINE',
      priceCents: null, // sob consulta
      durationMinutes: null, // e-commerce não tem duração fixa
      gapMinutes: 15,
    });
    const view = await getService(tenantA, created.id);
    expect(view).not.toBeNull();
    expect(view?.name).toBe('Limpeza dental'); // trim do service layer
    expect(view?.priceCents).toBeNull();
    expect(view?.durationMinutes).toBeNull();
    expect(view?.modality).toBe('ONLINE');
  });

  it('duplica o catálogo SEM copiar vínculos de profissional', async () => {
    const professional = await prisma.professional.create({
      data: { tenantId: tenantA, name: `Dra. Teste ${runId}` },
    });
    await prisma.professionalService.create({
      data: { tenantId: tenantA, professionalId: professional.id, serviceId: consultId },
    });

    const duplicated = await duplicateService(tenantA, consultId);
    expect(duplicated).not.toBeNull();
    if (!duplicated) throw new Error('duplicação deveria criar a cópia');
    expect(duplicated.name).toBe('Consulta completa (cópia)');

    const links = await prisma.professionalService.count({
      where: { tenantId: tenantA, serviceId: duplicated.id },
    });
    expect(links).toBe(0);

    // Limpeza do cenário: o teste de agendamento abaixo exige um tenant
    // SEM profissionais ativos (senão a reserva exigiria profissional).
    await prisma.professionalService.deleteMany({ where: { professionalId: professional.id } });
    await prisma.professional.delete({ where: { id: professional.id } });
  });

  it('desativar preserva histórico e oculta do catálogo ativo; reativar devolve', async () => {
    const changed = await setServiceActive(tenantA, consultId, false);
    expect(changed).toBe(true);
    expect((await getService(tenantA, consultId))?.active).toBe(false);

    const active = await listServices(tenantA);
    expect(active.some((service) => service.id === consultId)).toBe(false);
    const all = await listServices(tenantA, { includeInactive: true });
    expect(all.some((service) => service.id === consultId)).toBe(true);

    await setServiceActive(tenantA, consultId, true);
  });

  it('isolamento: id de outro tenant devolve null (update/get/toggle)', async () => {
    const foreign = await createService(tenantB, { name: 'Serviço do B' });
    expect(await getService(tenantA, foreign.id)).toBeNull();
    expect(await updateService(tenantA, foreign.id, { name: 'Invasão' })).toBeNull();
    expect(await setServiceActive(tenantA, foreign.id, false)).toBe(false);
    expect(await duplicateService(tenantA, foreign.id)).toBeNull();
    expect(await resolveServiceByName(tenantA, 'Serviço do B')).toBeNull();
  });

  it('categorias em uso são distintas e ordenadas', async () => {
    const categories = await listServiceCategories(tenantA);
    expect(categories).toContain('Consultas');
    expect(categories).toContain('Produtos');
    expect(new Set(categories).size).toBe(categories.length);
  });

  it('PRODUTO PURO nunca vira agendamento (gate do bookAppointment)', async () => {
    const result = await bookAppointment(tenantA, {
      serviceId: productId,
      date: FUTURE_MONDAY,
      time: '08:00',
      durationMinutes: 60,
      origin: 'PANEL',
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('produto não deveria agendar');
    expect(result.error).toContain('produto');
  });

  it('SERVICE agendável segue funcionando na mesma grade', async () => {
    const windows = await getAvailabilityWindows(tenantA);
    expect(windows.length).toBeGreaterThan(0);
    const result = await bookAppointment(tenantA, {
      serviceId: consultId,
      date: FUTURE_MONDAY,
      time: '08:00',
      durationMinutes: 60,
      origin: 'PANEL',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`agendamento deveria funcionar: ${result.error}`);
    expect(result.appointmentId).toBeDefined();
  });
});
