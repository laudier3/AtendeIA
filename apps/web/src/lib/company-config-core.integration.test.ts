/**
 * Configuração obrigatória da empresa no banco REAL: o status é decidido
 * e persistido SÓ no backend — fechar/salvar NUNCA marca completo; só
 * completeCompanyConfig valida os requisitos (segmento + 1 serviço ativo
 * + 1 janela de agenda + 1 FAQ ativa). Edição pós-conclusão degrada para
 * INCOMPLETE (completedAt anulado) e requisito quebrado depois degrada o
 * status EFETIVO. Isolamento por tenant em todas as leituras/escritas.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  completeCompanyConfig,
  getCompanyConfigOverview,
  getCompanyProfile,
  getEffectiveCompanyConfigStatus,
  upsertCompanyAiExtras,
  upsertCompanyIdentity,
  upsertCompanyIdentityPartial,
} from '@/lib/company-config-core';
import { COMPANY_INFO_TITLES } from '@/lib/company-config-shared';

const runId = randomUUID().slice(0, 8);

const tenantIds: string[] = [];
const userIds: string[] = [];
let tenantId = '';
let otherTenantId = '';
let userId = '';

async function createTenant(slug: string): Promise<string> {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `${slug}-${runId}`, name: `Config ${slug}`, planId: plan.id },
  });
  tenantIds.push(tenant.id);
  return tenant.id;
}

const IDENTITY = {
  segment: 'Odontologia',
  description: 'Clínica odontológica.',
  website: 'https://clinica.example.com',
  email: 'contato@clinica.example.com',
  phone: '(11) 99999-8888',
  address: 'Rua das Flores, 123',
  city: 'São Paulo',
  state: 'SP',
  country: 'Brasil',
} as const;

async function seedService(tenant: string): Promise<void> {
  await prisma.service.create({
    data: { tenantId: tenant, name: 'Limpeza', durationMinutes: 30, active: true },
  });
}

async function seedWindow(tenant: string): Promise<void> {
  await prisma.availabilityWindow.create({
    data: { tenantId: tenant, dayOfWeek: 1, startMinutes: 480, endMinutes: 600 },
  });
}

async function seedFaq(tenant: string): Promise<void> {
  await prisma.faqItem.create({
    data: { tenantId: tenant, question: 'Quais formas de pagamento?', answer: 'Pix e cartão.' },
  });
}

beforeAll(async () => {
  tenantId = await createTenant('config');
  otherTenantId = await createTenant('config-b');
  const user = await prisma.user.create({
    data: { email: `config-${runId}@example.com`, name: 'Gerente Config' },
  });
  userId = user.id;
  userIds.push(user.id);
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }); // cascade
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('status da configuração (backend decide pelo estado persistido)', () => {
  it('sem linha → NOT_CONFIGURED e requisitos todos pendentes', async () => {
    expect(await getEffectiveCompanyConfigStatus(tenantId)).toBe('NOT_CONFIGURED');
    const overview = await getCompanyConfigOverview(tenantId);
    expect(overview.status).toBe('NOT_CONFIGURED');
    expect(overview.persistedStatus).toBeNull();
    expect(overview.requirements).toEqual({
      segment: false,
      services: false,
      agenda: false,
      faq: false,
    });
  });

  it('salvar um passo NUNCA marca completo — vira INCOMPLETE', async () => {
    await upsertCompanyIdentity(tenantId, userId, IDENTITY);
    expect(await getEffectiveCompanyConfigStatus(tenantId)).toBe('INCOMPLETE');
    // Mesmo com segmento válido, faltam serviços/agenda/FAQ.
    const overview = await getCompanyConfigOverview(tenantId);
    expect(overview.status).toBe('INCOMPLETE');
    expect(overview.requirements.segment).toBe(true);
  });

  it('revisão com requisitos pendentes recusa e lista o que falta', async () => {
    const result = await completeCompanyConfig(tenantId, userId);
    expect(result).toEqual({ ok: false, missing: ['services', 'agenda', 'faq'] });
    expect(await getEffectiveCompanyConfigStatus(tenantId)).toBe('INCOMPLETE');
  });

  it('com todos os requisitos → COMPLETE (persistido, com completedAt)', async () => {
    await seedService(tenantId);
    await seedWindow(tenantId);
    await seedFaq(tenantId);

    expect(await completeCompanyConfig(tenantId, userId)).toEqual({ ok: true });
    expect(await getEffectiveCompanyConfigStatus(tenantId)).toBe('COMPLETE');

    const row = await prisma.companyConfig.findUniqueOrThrow({ where: { tenantId } });
    expect(row.status).toBe('COMPLETE');
    expect(row.completedAt).not.toBeNull();
    expect(row.updatedById).toBe(userId);

    const overview = await getCompanyConfigOverview(tenantId);
    expect(overview.status).toBe('COMPLETE');
    expect(overview.requirements).toEqual({
      segment: true,
      services: true,
      agenda: true,
      faq: true,
    });
    expect(overview.counts.services).toBe(1);
    expect(overview.counts.agendaWindows).toBe(1);
    expect(overview.counts.faqItems).toBe(1);
  });

  it('editar depois de concluir DEGRADA para INCOMPLETE (completedAt anulado)', async () => {
    await upsertCompanyAiExtras(tenantId, userId, {
      aiGreeting: 'Olá! Como posso ajudar?',
      aiPresentation: null,
      humanTransferRules: null,
    });
    const row = await prisma.companyConfig.findUniqueOrThrow({ where: { tenantId } });
    expect(row.status).toBe('INCOMPLETE');
    expect(row.completedAt).toBeNull();
    expect(await getEffectiveCompanyConfigStatus(tenantId)).toBe('INCOMPLETE');
  });

  it('requisito quebrado depois (FAQ apagada) degrada o status EFETIVO', async () => {
    await completeCompanyConfig(tenantId, userId);
    expect(await getEffectiveCompanyConfigStatus(tenantId)).toBe('COMPLETE');

    await prisma.faqItem.deleteMany({ where: { tenantId } });
    // Persistido continua COMPLETE, mas o EFETIVO volta a INCOMPLETE —
    // o modal reabre até a empresa revisar de novo.
    const row = await prisma.companyConfig.findUniqueOrThrow({ where: { tenantId } });
    expect(row.status).toBe('COMPLETE');
    expect(await getEffectiveCompanyConfigStatus(tenantId)).toBe('INCOMPLETE');
    const overview = await getCompanyConfigOverview(tenantId);
    expect(overview.status).toBe('INCOMPLETE');
    expect(overview.requirements.faq).toBe(false);
  });

  it('isolamento: completar um tenant nunca muda o outro', async () => {
    expect(await getEffectiveCompanyConfigStatus(otherTenantId)).toBe('NOT_CONFIGURED');
    await upsertCompanyIdentity(otherTenantId, userId, { ...IDENTITY, segment: 'Beleza' });
    await completeCompanyConfig(tenantId, userId);
    expect(await getEffectiveCompanyConfigStatus(otherTenantId)).toBe('INCOMPLETE');
  });
});

describe('perfil da empresa para a IA (getCompanyProfile)', () => {
  it('null quando a empresa não configurou nada', async () => {
    expect(await getCompanyProfile(otherTenantId)).not.toBeNull();
    const fresh = await createTenant('config-profile');
    expect(await getCompanyProfile(fresh)).toBeNull();
  });

  it('devolve os campos persistidos (nunca dados de outro tenant)', async () => {
    const profile = await getCompanyProfile(otherTenantId);
    expect(profile?.segment).toBe('Beleza');
    expect(profile?.website).toBe('https://clinica.example.com');
    const main = await getCompanyProfile(tenantId);
    expect(main?.segment).toBe('Odontologia');
    expect(main?.aiGreeting).toBe('Olá! Como posso ajudar?');
  });
});

describe('sincronização com o formulário de dados da empresa (out/2026)', () => {
  it('upsertCompanyIdentityPartial grava SÓ description/address e degrada COMPLETE → INCOMPLETE', async () => {
    const tenant = await createTenant('config-partial');
    await upsertCompanyIdentity(tenant, userId, IDENTITY);
    await seedService(tenant);
    await seedWindow(tenant);
    await seedFaq(tenant);
    expect(await completeCompanyConfig(tenant, userId)).toEqual({ ok: true });
    expect(await getEffectiveCompanyConfigStatus(tenant)).toBe('COMPLETE');

    await upsertCompanyIdentityPartial(tenant, userId, {
      description: 'Novo sobre.',
      address: null,
    });

    const row = await prisma.companyConfig.findUniqueOrThrow({ where: { tenantId: tenant } });
    expect(row.description).toBe('Novo sobre.');
    expect(row.address).toBeNull();
    // Demais campos da identidade INTACTOS — o partial nunca os toca.
    expect(row.segment).toBe(IDENTITY.segment);
    expect(row.phone).toBe(IDENTITY.phone);
    expect(row.status).toBe('INCOMPLETE');
    expect(row.completedAt).toBeNull();
    expect(await getEffectiveCompanyConfigStatus(tenant)).toBe('INCOMPLETE');
  });

  it('upsertCompanyIdentityPartial cria a linha quando o tenant nunca configurou', async () => {
    const tenant = await createTenant('config-partial-fresh');
    await upsertCompanyIdentityPartial(tenant, null, {
      description: 'Só o form de dados da empresa.',
      address: 'Rua X, 1',
    });

    const row = await prisma.companyConfig.findUniqueOrThrow({ where: { tenantId: tenant } });
    expect(row?.description).toBe('Só o form de dados da empresa.');
    expect(row?.status).toBe('INCOMPLETE');
    expect(row?.segment).toBeNull();
  });

  it('upsertCompanyIdentity semeia o INFO Contato uma vez só (one-way)', async () => {
    const tenant = await createTenant('config-contact');
    await upsertCompanyIdentity(tenant, userId, IDENTITY); // email + phone

    const seeded = await prisma.agentKnowledgeItem.findFirstOrThrow({
      where: { tenantId: tenant, kind: 'INFO', title: COMPANY_INFO_TITLES.contact },
    });
    expect(seeded.content).toBe('E-mail: contato@clinica.example.com · Telefone: (11) 99999-8888');

    // Regravar a identidade com outros dados NUNCA sobrescreve o item —
    // conteúdo do formulário de dados da empresa é do usuário.
    await upsertCompanyIdentity(tenant, userId, {
      ...IDENTITY,
      email: 'novo@clinica.example.com',
      phone: null,
    });
    const after = await prisma.agentKnowledgeItem.findFirstOrThrow({
      where: { tenantId: tenant, kind: 'INFO', title: COMPANY_INFO_TITLES.contact },
    });
    expect(after.content).toBe('E-mail: contato@clinica.example.com · Telefone: (11) 99999-8888');
  });

  it('sem e-mail/telefone, o seed de contato não cria item', async () => {
    const tenant = await createTenant('config-contact-empty');
    await upsertCompanyIdentity(tenant, userId, { ...IDENTITY, email: null, phone: null });
    expect(
      await prisma.agentKnowledgeItem.count({
        where: { tenantId: tenant, kind: 'INFO', title: COMPANY_INFO_TITLES.contact },
      }),
    ).toBe(0);
  });
});
