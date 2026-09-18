/**
 * Semântica da tabela Session contra o Postgres REAL (padrão do
 * tenant-isolation): criação, revogação e expiração. O app grava só o
 * SHA-256 do token — o token puro nunca toca o banco (spec §6).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from './client';

const runId = randomUUID().slice(0, 8);
const userEmail = `session-${runId}@teste.smartatende.local`;

let userId = '';

function sha256(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

beforeAll(async () => {
  const user = await prisma.user.create({ data: { email: userEmail, name: 'Sessão Teste' } });
  userId = user.id;
});

afterAll(async () => {
  await prisma.session.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { email: userEmail } });
  await prisma.$disconnect();
});

describe('sessões (banco real)', () => {
  it('cria sessão pelo hash do token e a encontra de volta', async () => {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = sha256(token);

    const session = await prisma.session.create({
      data: { tokenHash, userId, expiresAt: new Date(Date.now() + 60_000) },
    });

    const found = await prisma.session.findUnique({ where: { tokenHash } });
    expect(found?.id).toBe(session.id);

    // O token puro NÃO está no banco (só o hash).
    expect(JSON.stringify(found)).not.toContain(token);
  });

  it('revogar (logout) apaga a linha: token deixa de valer', async () => {
    const tokenHash = sha256(randomBytes(32).toString('base64url'));
    await prisma.session.create({
      data: { tokenHash, userId, expiresAt: new Date(Date.now() + 60_000) },
    });

    await prisma.session.deleteMany({ where: { tokenHash } });
    expect(await prisma.session.findUnique({ where: { tokenHash } })).toBeNull();
  });

  it('sessão expirada não sobrevive à validação por expiresAt', async () => {
    const tokenHash = sha256(randomBytes(32).toString('base64url'));
    await prisma.session.create({
      data: { tokenHash, userId, expiresAt: new Date(Date.now() - 1_000) },
    });

    const valid = await prisma.session.findMany({
      where: { tokenHash, expiresAt: { gt: new Date() } },
    });
    expect(valid).toHaveLength(0);
  });

  it('apagar o usuário cascateia as sessões dele', async () => {
    const temp = await prisma.user.create({
      data: { email: `session-cascade-${runId}@teste.smartatende.local`, name: 'Cascade' },
    });
    await prisma.session.create({
      data: {
        tokenHash: sha256(randomBytes(32).toString('base64url')),
        userId: temp.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await prisma.user.delete({ where: { id: temp.id } });
    expect(await prisma.session.findMany({ where: { userId: temp.id } })).toHaveLength(0);
  });
});
