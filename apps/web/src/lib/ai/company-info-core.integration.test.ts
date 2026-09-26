/**
 * Dados da empresa para a IA (Fase 6): banco REAL (Postgres do compose),
 * sem rede. O formulário alimenta os AgentKnowledgeItem INFO por título
 * fixo (upsert idempotente — nunca duplica), o Tenant.workingHours e a
 * lista de Service (replace completo, sortOrder = índice). Campos vazios
 * desativam sem apagar; itens INFO de outras origens nunca são tocados.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { COMPANY_INFO_TITLES, getCompanyInfo, saveCompanyInfo } from '@/lib/ai/company-info-core';

const runId = randomUUID().slice(0, 8);

let tenantId = '';

const FULL_INPUT = {
  about: 'Clínica odontológica com 10 anos de história.',
  address: 'Rua das Flores, 123 — Centro',
  workingHours: 'Segunda a sexta, 8h às 18h. Sábado, 8h às 12h.',
  paymentMethods: 'Pix, cartão de crédito e débito.',
  contact: '(11) 99999-0000',
  services: [
    { name: 'Limpeza', description: 'Profilaxia completa', priceCents: 15000, durationMinutes: 40 },
    { name: 'Clareamento', description: 'Sessão única', priceCents: 80000, durationMinutes: 60 },
  ],
};

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `company-${runId}`, name: 'Company Tenant', planId: starter.id },
  });
  tenantId = tenant.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.$disconnect();
});

async function infoItems() {
  return prisma.agentKnowledgeItem.findMany({
    where: { tenantId },
    orderBy: { title: 'asc' },
    select: { kind: true, title: true, content: true, active: true },
  });
}

describe('saveCompanyInfo + getCompanyInfo', () => {
  it('cria os 4 itens INFO por título fixo, horários e serviços', async () => {
    await saveCompanyInfo(tenantId, FULL_INPUT);

    const items = await infoItems();
    const info = items.filter((item) => item.kind === 'INFO');
    expect(info).toHaveLength(4);
    const byTitle = new Map(info.map((item) => [item.title, item]));
    expect(byTitle.get(COMPANY_INFO_TITLES.about)?.content).toBe(FULL_INPUT.about);
    expect(byTitle.get(COMPANY_INFO_TITLES.address)?.content).toBe(FULL_INPUT.address);
    expect(byTitle.get(COMPANY_INFO_TITLES.paymentMethods)?.content).toBe(
      FULL_INPUT.paymentMethods,
    );
    expect(byTitle.get(COMPANY_INFO_TITLES.contact)?.content).toBe(FULL_INPUT.contact);
    expect(info.every((item) => item.active)).toBe(true);

    const tenant = await prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { workingHours: true },
    });
    expect(tenant.workingHours).toBe(FULL_INPUT.workingHours);

    const services = await prisma.service.findMany({
      where: { tenantId },
      orderBy: { sortOrder: 'asc' },
    });
    expect(services.map((s) => [s.name, s.priceCents, s.sortOrder, s.active])).toEqual([
      ['Limpeza', 15000, 0, true],
      ['Clareamento', 80000, 1, true],
    ]);
  });

  it('re-gravar é upsert por título (nunca duplica) e troca o conteúdo', async () => {
    await saveCompanyInfo(tenantId, {
      ...FULL_INPUT,
      about: '  Novo sobre com espaços nas bordas.  ',
    });

    const info = (await infoItems()).filter((item) => item.kind === 'INFO');
    expect(info).toHaveLength(4);
    expect(info.find((item) => item.title === COMPANY_INFO_TITLES.about)?.content).toBe(
      'Novo sobre com espaços nas bordas.',
    );
  });

  it('workingHours vazio vira null no Tenant (gate das tools desliga)', async () => {
    await saveCompanyInfo(tenantId, { ...FULL_INPUT, workingHours: '   ' });

    const tenant = await prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { workingHours: true },
    });
    expect(tenant.workingHours).toBeNull();
  });

  it('serviços são substituídos em bloco (a lista do form é a fonte da verdade)', async () => {
    await saveCompanyInfo(tenantId, {
      ...FULL_INPUT,
      services: [{ name: 'Implante', priceCents: 300000, durationMinutes: 90 }],
    });

    const services = await prisma.service.findMany({ where: { tenantId } });
    expect(services.map((s) => s.name)).toEqual(['Implante']);
    expect(services[0]?.sortOrder).toBe(0);

    // Lista vazia apaga todos.
    await saveCompanyInfo(tenantId, { ...FULL_INPUT, services: [] });
    expect(await prisma.service.count({ where: { tenantId } })).toBe(0);
  });

  it('campo vazio desativa SEM apagar; re-salvar reativa o mesmo item', async () => {
    await saveCompanyInfo(tenantId, { ...FULL_INPUT, address: '' });

    const disabled = await prisma.agentKnowledgeItem.findFirstOrThrow({
      where: { tenantId, kind: 'INFO', title: COMPANY_INFO_TITLES.address },
    });
    expect(disabled.active).toBe(false);
    expect(disabled.content).toBe(FULL_INPUT.address); // conteúdo preservado

    await saveCompanyInfo(tenantId, FULL_INPUT);
    const reactivated = await prisma.agentKnowledgeItem.findFirstOrThrow({
      where: { tenantId, kind: 'INFO', title: COMPANY_INFO_TITLES.address },
    });
    expect(reactivated.active).toBe(true);
  });

  it('itens INFO de OUTRAS origens nunca são tocados', async () => {
    await prisma.agentKnowledgeItem.create({
      data: {
        tenantId,
        kind: 'POLICY',
        title: 'Regra de conduta',
        content: 'Interna',
        active: true,
      },
    });
    const customInfo = await prisma.agentKnowledgeItem.create({
      data: { tenantId, kind: 'INFO', title: 'Diferencial', content: 'Feito à mão', active: true },
    });

    await saveCompanyInfo(tenantId, FULL_INPUT);

    const policy = await prisma.agentKnowledgeItem.findFirstOrThrow({
      where: { tenantId, kind: 'POLICY', title: 'Regra de conduta' },
    });
    expect(policy.active).toBe(true);

    const custom = await prisma.agentKnowledgeItem.findUniqueOrThrow({
      where: { id: customInfo.id },
    });
    expect(custom.content).toBe('Feito à mão');
    expect(custom.active).toBe(true);
  });

  it('getCompanyInfo devolve o round-trip exato do formulário', async () => {
    await saveCompanyInfo(tenantId, FULL_INPUT);
    const info = await getCompanyInfo(tenantId);

    expect(info).toEqual({
      about: FULL_INPUT.about,
      address: FULL_INPUT.address,
      workingHours: FULL_INPUT.workingHours,
      paymentMethods: FULL_INPUT.paymentMethods,
      contact: FULL_INPUT.contact,
      services: FULL_INPUT.services.map((service) => ({
        ...service,
        description: service.description ?? '',
      })),
    });
  });
});
