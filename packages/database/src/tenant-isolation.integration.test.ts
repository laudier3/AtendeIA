/**
 * Teste de isolamento de tenant (obrigatório pela spec §7).
 *
 * Executa contra o Postgres REAL do compose (projeto `integration` do
 * Vitest; o globalSetup carrega o .env e falha com mensagem clara se o
 * banco estiver fora do ar). Nada é mockado.
 *
 * Propriedade verificada na Fase 1 (nível de modelo de dados):
 *   - um usuário vinculado ao Tenant A não aparece em NENHUMA query
 *     escopada pelo Tenant B;
 *   - o vínculo UserTenant exige (userId, tenantId) corretos.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from './client';

const runId = randomUUID().slice(0, 8);
const tenantASlug = `iso-a-${runId}`;
const tenantBSlug = `iso-b-${runId}`;
const userAEmail = `iso-user-a-${runId}@teste.smartatende.local`;
const userBEmail = `iso-user-b-${runId}@teste.smartatende.local`;

let tenantAId = '';
let tenantBId = '';
let userAId = '';

describe('isolamento de tenant (banco real)', () => {
  it('prepara tenants A e B com usuários distintos', async () => {
    const starter = await prisma.plan.findUnique({ where: { code: 'STARTER' } });
    expect(starter).not.toBeNull();
    if (!starter) throw new Error('Seed ausente — rode `npm run db:seed` antes dos testes.');

    const [tenantA, tenantB, userA, userB] = await Promise.all([
      prisma.tenant.create({
        data: { slug: tenantASlug, name: 'Tenant A (teste)', planId: starter.id },
      }),
      prisma.tenant.create({
        data: { slug: tenantBSlug, name: 'Tenant B (teste)', planId: starter!.id },
      }),
      prisma.user.create({ data: { email: userAEmail, name: 'Usuário A' } }),
      prisma.user.create({ data: { email: userBEmail, name: 'Usuário B' } }),
    ]);

    tenantAId = tenantA.id;
    tenantBId = tenantB.id;
    userAId = userA.id;

    // A pertence a A; B pertence a B.
    await prisma.userTenant.createMany({
      data: [
        { userId: userA.id, tenantId: tenantA.id, role: 'OWNER' },
        { userId: userB.id, tenantId: tenantB.id, role: 'OWNER' },
      ],
    });

    expect(tenantAId).not.toBe(tenantBId);
  });

  it('usuário do Tenant A não aparece escopado pelo Tenant B', async () => {
    // Query escopada por tenantId — exatamente o padrão que todo
    // repositório da plataforma vai seguir nas próximas fases.
    const membershipInB = await prisma.userTenant.findUnique({
      where: { userId_tenantId: { userId: userAId, tenantId: tenantBId } },
    });
    expect(membershipInB).toBeNull();

    const usersInB = await prisma.userTenant.findMany({
      where: { tenantId: tenantBId },
      select: { userId: true },
    });
    const userIdsInB = usersInB.map((row) => row.userId);
    expect(userIdsInB).not.toContain(userAId);

    // Controle: o vínculo correto existe no Tenant A.
    const membershipInA = await prisma.userTenant.findUnique({
      where: { userId_tenantId: { userId: userAId, tenantId: tenantAId } },
    });
    expect(membershipInA?.role).toBe('OWNER');
  });

  it('integridade referencial: remover tenant remove vínculos, não usuários', async () => {
    // onDelete: Cascade no UserTenant garante que apagar um tenant não
    // vaza nem derruba dados de outros tenants/usuários.
    await prisma.tenant.delete({ where: { id: tenantBId } });

    const userBStillExists = await prisma.user.findUnique({
      where: { email: userBEmail },
    });
    expect(userBStillExists).not.toBeNull();

    const linksOfB = await prisma.userTenant.findMany({
      where: { tenantId: tenantBId },
    });
    expect(linksOfB).toHaveLength(0);
  });
});

afterAll(async () => {
  // Limpeza: remove apenas o que este teste criou (slugs/emails únicos).
  await prisma.userTenant.deleteMany({ where: { tenantId: tenantAId } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
  await prisma.user.deleteMany({ where: { email: { in: [userAEmail, userBEmail] } } });
  await prisma.$disconnect();
});
