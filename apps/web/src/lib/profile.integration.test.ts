/**
 * Perfil do usuário — integração com banco REAL (projeto `integration`,
 * globalSetup exige Postgres). Cobre (spec §2–§9): carregar perfil sem
 * expor googleId (só googleLinked), editar nome/telefone/endereço/
 * documento com dígitos puros e vazio→null, e o teste ANTI-IDOR da
 * server action: o formData pode carregar o id de OUTRO usuário — a
 * action ignora e atualiza APENAS o usuário da sessão (mocked).
 *
 * Mocks mínimos: `server-only` (não-React), `next/cache` (revalidate
 * é do framework) e `@/lib/auth` (sessão vem do cookie — aqui o
 * getCurrentUser devolve o usuário B).
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { prisma } from '@smartatende/database';
import { updateProfileAction } from '@/app/actions/profile';
import { getProfileView, updateProfile } from '@/lib/profile-core';

const runId = randomUUID().slice(0, 8);

let tenantId = '';
let userAId = '';
let userBId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `prof-${runId}`, name: 'Profile Tenant', planId: starter.id },
  });
  tenantId = tenant.id;

  const userA = await prisma.user.create({
    data: { email: `prof-a-${runId}@exemplo.com`, name: 'Usuário A' },
  });
  const userB = await prisma.user.create({
    data: { email: `prof-b-${runId}@exemplo.com`, name: 'Usuário B' },
  });
  userAId = userA.id;
  userBId = userB.id;
  await prisma.userTenant.createMany({
    data: [
      { userId: userA.id, tenantId: tenant.id, role: 'OWNER' },
      { userId: userB.id, tenantId: tenant.id, role: 'AGENT' },
    ],
  });
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } }); // cascade userTenant
  await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  await prisma.$disconnect();
});

describe('getProfileView', () => {
  it('carrega os campos do perfil sem expor o googleId (só googleLinked)', async () => {
    const view = await getProfileView(userAId);
    expect(view).not.toBeNull();
    expect(view?.name).toBe('Usuário A');
    expect(view?.email).toBe(`prof-a-${runId}@exemplo.com`);
    expect(view?.googleLinked).toBe(false);
    expect(view && 'googleId' in view).toBe(false); // sub NUNCA sai da lib
  });
});

describe('updateProfile', () => {
  it('salva nome/telefone/endereço e documento fiscal em dígitos puros', async () => {
    await updateProfile(userAId, {
      name: 'Usuário A Atualizado',
      phone: '11999998888',
      documentType: 'CPF',
      document: '11144477735',
      zipCode: '01310100',
      address: 'Avenida Paulista',
      addressNumber: '1000',
      complement: 'Sala 10',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
      state: 'SP',
      country: 'Brasil',
    });

    const row = await prisma.user.findUniqueOrThrow({ where: { id: userAId } });
    expect(row.name).toBe('Usuário A Atualizado');
    expect(row.phone).toBe('11999998888');
    expect(row.documentType).toBe('CPF');
    expect(row.document).toBe('11144477735');
    expect(row.zipCode).toBe('01310100');
    expect(row.address).toBe('Avenida Paulista');
    expect(row.addressNumber).toBe('1000');
    expect(row.complement).toBe('Sala 10');
    expect(row.neighborhood).toBe('Bela Vista');
    expect(row.city).toBe('São Paulo');
    expect(row.state).toBe('SP');
    expect(row.country).toBe('Brasil');
  });

  it('campos vazios viram null (nunca string vazia)', async () => {
    await updateProfile(userAId, {
      name: 'Usuário A',
      phone: '',
      documentType: '',
      document: '',
      zipCode: '',
      address: '',
      addressNumber: '',
      complement: '',
      neighborhood: '',
      city: '',
      state: '',
      country: '',
    });
    const row = await prisma.user.findUniqueOrThrow({ where: { id: userAId } });
    expect(row.phone).toBeNull();
    expect(row.documentType).toBeNull();
    expect(row.document).toBeNull();
    expect(row.zipCode).toBeNull();
    expect(row.address).toBeNull();
    expect(row.country).toBeNull();
  });
});

describe('updateProfileAction (anti-IDOR)', () => {
  it('atualiza SÓ o usuário da sessão — id de outro usuário no formData é ignorado', async () => {
    const userANameBefore = (await prisma.user.findUniqueOrThrow({ where: { id: userAId } })).name;

    // Sessão do usuário B; o formData tenta carregar o id do usuário A.
    authMock.getCurrentUser.mockResolvedValue({
      id: userBId,
      tenant: { id: tenantId, role: 'AGENT' },
    });
    const formData = new FormData();
    formData.set('id', userAId); // hostil — o servidor não deve confiar
    formData.set('name', 'Nome do Usuário B');
    formData.set('phone', '11987654321');
    formData.set('documentType', '');
    formData.set('document', '');
    formData.set('zipCode', '');
    formData.set('address', '');
    formData.set('addressNumber', '');
    formData.set('complement', '');
    formData.set('neighborhood', '');
    formData.set('city', '');
    formData.set('state', '');
    formData.set('country', '');

    const state = await updateProfileAction({}, formData);
    expect(state.message).toBe('Perfil atualizado com sucesso.');

    const userA = await prisma.user.findUniqueOrThrow({ where: { id: userAId } });
    const userB = await prisma.user.findUniqueOrThrow({ where: { id: userBId } });
    expect(userA.name).toBe(userANameBefore); // intocável
    expect(userB.name).toBe('Nome do Usuário B'); // o dono da sessão, sim
  });
});
