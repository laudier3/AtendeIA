/**
 * Dados da empresa para a IA (Fase 6 + sincronização out/2026): banco REAL
 * (Postgres do compose), sem rede. Sincronização: 'Sobre a empresa' e
 * 'Endereço' do formulário são OS MESMOS campos do modal de configuração —
 * CompanyConfig.description/address é a fonte canônica (editar degrada a
 * revisão para INCOMPLETE; vazio limpa, não desativa INFO). Só 'Formas de
 * pagamento' e 'Contato' continuam como AgentKnowledgeItem INFO por título
 * fixo (upsert idempotente — nunca duplica) e o Tenant.workingHours.
 * Campos vazios desativam sem apagar; itens INFO de outras origens nunca
 * são tocados. Desde a Fase 12 o formulário NÃO toca em Service (o
 * catálogo central é a fonte da verdade — regressão aqui garante que o
 * save nunca mais apaga/replace serviços com vínculos).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { upsertCompanyIdentity } from '@/lib/company-config-core';
import { COMPANY_INFO_TITLES, getCompanyInfo, saveCompanyInfo } from '@/lib/ai/company-info-core';

const runId = randomUUID().slice(0, 8);

let tenantId = '';

const FULL_INPUT = {
  about: 'Clínica odontológica com 10 anos de história.',
  address: 'Rua das Flores, 123 — Centro',
  workingHours: 'Segunda a sexta, 8h às 18h. Sábado, 8h às 12h.',
  paymentMethods: 'Pix, cartão de crédito e débito.',
  contact: '(11) 99999-0000',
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

async function configRow() {
  return prisma.companyConfig.findUnique({ where: { tenantId } });
}

describe('saveCompanyInfo + getCompanyInfo (sincronizado com CompanyConfig)', () => {
  it('about/address gravam no CompanyConfig (INCOMPLETE) e pagamento/contato viram INFO', async () => {
    await saveCompanyInfo(tenantId, FULL_INPUT);

    // CompanyConfig é a fonte canônica de 'Sobre a empresa'/'Endereço' —
    // a MESMA linha do modal de configuração (edição degrada a revisão).
    const row = await configRow();
    expect(row?.description).toBe(FULL_INPUT.about);
    expect(row?.address).toBe(FULL_INPUT.address);
    expect(row?.status).toBe('INCOMPLETE');

    // Só os 2 títulos restantes vivem como INFO.
    const info = (await infoItems()).filter((item) => item.kind === 'INFO');
    expect(info).toHaveLength(2);
    const byTitle = new Map(info.map((item) => [item.title, item]));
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
  });

  it('re-gravar troca o conteúdo (upsert — nunca duplica) e mantém INCOMPLETE', async () => {
    await saveCompanyInfo(tenantId, {
      ...FULL_INPUT,
      about: '  Novo sobre com espaços nas bordas.  ',
    });

    const row = await configRow();
    expect(row?.description).toBe('Novo sobre com espaços nas bordas.');

    const info = (await infoItems()).filter((item) => item.kind === 'INFO');
    expect(info).toHaveLength(2);
  });

  it('workingHours vazio vira null no Tenant (gate das tools desliga)', async () => {
    await saveCompanyInfo(tenantId, { ...FULL_INPUT, workingHours: '   ' });

    const tenant = await prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { workingHours: true },
    });
    expect(tenant.workingHours).toBeNull();
  });

  it('NUNCA toca no catálogo de serviços (Fase 12 — regressão do replace)', async () => {
    // Serviço com vínculo de profissional + agendamento: se o save fizesse
    // replace/delete, tudo isso cairia junto.
    const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
    const service = await prisma.service.create({
      data: { tenantId, name: 'Limpeza', priceCents: 15000, active: true },
    });
    const professional = await prisma.professional.create({
      data: {
        tenantId,
        name: `Dra. ${runId}`,
        active: true,
        serviceLinks: { create: { tenantId, serviceId: service.id } },
      },
    });

    await saveCompanyInfo(tenantId, FULL_INPUT);

    const serviceAfter = await prisma.service.findUniqueOrThrow({ where: { id: service.id } });
    expect(serviceAfter.name).toBe('Limpeza');
    expect(serviceAfter.active).toBe(true);
    expect(await prisma.professionalService.count({ where: { tenantId } })).toBe(1);
    expect(await prisma.professional.count({ where: { id: professional.id } })).toBe(1);
  });

  it('about/address vazios viram NULL no CompanyConfig (sem desativar INFO)', async () => {
    await saveCompanyInfo(tenantId, { ...FULL_INPUT, about: '', address: '   ' });

    const row = await configRow();
    expect(row?.description).toBeNull();
    expect(row?.address).toBeNull();

    // Pagamento/contato seguem intactos e ativos.
    const info = (await infoItems()).filter((item) => item.kind === 'INFO');
    expect(info).toHaveLength(2);
    expect(info.every((item) => item.active)).toBe(true);

    await saveCompanyInfo(tenantId, FULL_INPUT);
    expect((await configRow())?.description).toBe(FULL_INPUT.about);
  });

  it('campo INFO vazio desativa SEM apagar; re-salvar reativa o mesmo item', async () => {
    await saveCompanyInfo(tenantId, { ...FULL_INPUT, paymentMethods: '' });

    const disabled = await prisma.agentKnowledgeItem.findFirstOrThrow({
      where: { tenantId, kind: 'INFO', title: COMPANY_INFO_TITLES.paymentMethods },
    });
    expect(disabled.active).toBe(false);
    expect(disabled.content).toBe(FULL_INPUT.paymentMethods); // conteúdo preservado

    await saveCompanyInfo(tenantId, FULL_INPUT);
    const reactivated = await prisma.agentKnowledgeItem.findFirstOrThrow({
      where: { tenantId, kind: 'INFO', title: COMPANY_INFO_TITLES.paymentMethods },
    });
    expect(reactivated.active).toBe(true);
  });

  it('itens INFO legados (Sobre a empresa/Endereço) não são lidos nem tocados', async () => {
    // Conteúdo legado pré-sincronização: fica de fora do form (a fonte é o
    // CompanyConfig) e o save NÃO o altera (a migração o desliga em prod).
    await prisma.agentKnowledgeItem.createMany({
      data: [
        {
          tenantId,
          kind: 'INFO',
          title: COMPANY_INFO_TITLES.about,
          content: 'Legado sobre a empresa.',
          active: true,
        },
        {
          tenantId,
          kind: 'INFO',
          title: COMPANY_INFO_TITLES.address,
          content: 'Legado endereço.',
          active: true,
        },
      ],
    });

    await saveCompanyInfo(tenantId, FULL_INPUT);

    const legacyAbout = await prisma.agentKnowledgeItem.findFirstOrThrow({
      where: { tenantId, kind: 'INFO', title: COMPANY_INFO_TITLES.about },
    });
    expect(legacyAbout.content).toBe('Legado sobre a empresa.');
    expect(legacyAbout.active).toBe(true);

    // getCompanyInfo devolve o valor do CompanyConfig, NUNCA o legado.
    const info = await getCompanyInfo(tenantId);
    expect(info.about).toBe(FULL_INPUT.about);
    expect(info.address).toBe(FULL_INPUT.address);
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
    });
  });

  it('sincronização com o modal: identidade salva lá alimenta o formulário aqui', async () => {
    const user = await prisma.user.create({
      data: { email: `company-sync-${runId}@example.com`, name: 'Dono Sync' },
    });
    try {
      await upsertCompanyIdentity(tenantId, user.id, {
        segment: 'Odontologia',
        description: 'Descrição vinda do modal.',
        website: null,
        email: 'contato@clinica.example.com',
        phone: null,
        address: 'Endereço vindo do modal, 456',
        city: 'São Paulo',
        state: 'SP',
        country: 'Brasil',
      });

      const info = await getCompanyInfo(tenantId);
      expect(info.about).toBe('Descrição vinda do modal.');
      expect(info.address).toBe('Endereço vindo do modal, 456');
    } finally {
      await prisma.user.deleteMany({ where: { id: user.id } });
    }
  });
});
