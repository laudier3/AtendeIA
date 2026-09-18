/**
 * Regras de negócio do callback do Google — integração com banco REAL
 * (projeto `integration` do Vitest, globalSetup exige Postgres). Sem
 * rede. Cobre (spec §1): usuário NOVO (cria usuário + empresa STARTER +
 * OWNER, nunca duplica), existente pelo googleId (login direto), e-mail
 * confirmado localmente (vincula e loga), e-mail SEM confirmação
 * (conflito honesto — anti-hijack), e vinculação manual (linked/taken).
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { linkGoogleToUser, loginWithGoogleUser } from '@/lib/auth/google-callback';
import type { GoogleUserInfo } from '@/lib/auth/google';

const runId = randomUUID().slice(0, 8);
const SUB_PREFIX = `sub-${runId}`;

let starterPlanId = '';

let verifiedUserId = '';
let unverifiedUserId = '';
let googleUserId = '';
let googleUserTenantId = '';

const createdTenantIds: string[] = [];
const createdUserIds: string[] = [];

function googleInfo(sub: string, email: string): GoogleUserInfo {
  return { sub, email, emailVerified: true, name: 'Pessoa Teste', picture: null };
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;

  // Conta com e-mail confirmado localmente, sem Google.
  const verified = await prisma.user.create({
    data: {
      email: `verificado-${runId}@exemplo.com`,
      name: 'Usuário Verificado',
      passwordHash: 'hash',
      emailVerifiedAt: new Date(),
    },
  });
  verifiedUserId = verified.id;
  createdUserIds.push(verified.id);

  // Conta com o MESMO e-mail mas ainda NÃO confirmada (anti-hijack).
  const unverified = await prisma.user.create({
    data: {
      email: `pendente-${runId}@exemplo.com`,
      name: 'Usuário Pendente',
      passwordHash: 'hash',
    },
  });
  unverifiedUserId = unverified.id;
  createdUserIds.push(unverified.id);

  // Conta já vinculada ao Google (login repetido não duplica).
  const tenant = await prisma.tenant.create({
    data: { slug: `gcb-${runId}`, name: 'Tenant do Google User', planId: starterPlanId },
  });
  createdTenantIds.push(tenant.id);
  const googleUser = await prisma.user.create({
    data: {
      email: `google-${runId}@exemplo.com`,
      name: 'Usuário Google',
      googleId: `${SUB_PREFIX}-existente`,
      emailVerifiedAt: new Date(),
    },
  });
  googleUserId = googleUser.id;
  googleUserTenantId = tenant.id;
  createdUserIds.push(googleUser.id);
  await prisma.userTenant.create({
    data: { userId: googleUser.id, tenantId: tenant.id, role: 'OWNER' },
  });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } }); // cascade userTenant
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

describe('loginWithGoogleUser', () => {
  it('usuário NOVO: cria conta + empresa STARTER com papel OWNER', async () => {
    const sub = `${SUB_PREFIX}-novo`;
    const email = `novo-${runId}@exemplo.com`;
    const outcome = await loginWithGoogleUser(googleInfo(sub, email));

    expect(outcome.kind).toBe('logged-in');
    if (outcome.kind !== 'logged-in') throw new Error('esperado logged-in');
    expect(outcome.created).toBe(true);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: outcome.userId } });
    createdUserIds.push(user.id);
    expect(user.googleId).toBe(sub); // identificador interno = sub, nunca o e-mail
    expect(user.email).toBe(email);
    expect(user.emailVerifiedAt).not.toBeNull(); // e-mail veio verificado pelo Google

    const membership = await prisma.userTenant.findFirstOrThrow({
      where: { userId: user.id },
      include: { tenant: true },
    });
    createdTenantIds.push(membership.tenant.id);
    expect(membership.role).toBe('OWNER');
    expect(membership.tenant.planId).toBe(starterPlanId);
    expect(membership.tenant.name).toContain('Empresa de ');
  });

  it('existente pelo googleId: login direto, SEM duplicar usuário', async () => {
    const outcome = await loginWithGoogleUser(
      googleInfo(`${SUB_PREFIX}-existente`, `google-${runId}@exemplo.com`),
    );
    expect(outcome).toEqual({
      kind: 'logged-in',
      userId: googleUserId,
      tenantId: googleUserTenantId,
      created: false,
    });
    const count = await prisma.user.count({ where: { googleId: `${SUB_PREFIX}-existente` } });
    expect(count).toBe(1);
  });

  it('e-mail já cadastrado E confirmado → vincula o Google e loga', async () => {
    const outcome = await loginWithGoogleUser(
      googleInfo(`${SUB_PREFIX}-vinculado`, `verificado-${runId}@exemplo.com`),
    );
    expect(outcome).toEqual({
      kind: 'logged-in',
      userId: verifiedUserId,
      tenantId: '',
      created: false,
    });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: verifiedUserId } });
    expect(user.googleId).toBe(`${SUB_PREFIX}-vinculado`);
  });

  it('e-mail cadastrado SEM confirmação local → conflito (não vincula)', async () => {
    const outcome = await loginWithGoogleUser(
      googleInfo(`${SUB_PREFIX}-pendente`, `pendente-${runId}@exemplo.com`),
    );
    expect(outcome).toEqual({ kind: 'email-conflict' });

    const user = await prisma.user.findUniqueOrThrow({ where: { id: unverifiedUserId } });
    expect(user.googleId).toBeNull(); // o pré-registro de terceiro não captura o login
  });
});

describe('linkGoogleToUser (vinculação pelo perfil)', () => {
  it('vincula usuário sem Google e idempotente no mesmo usuário', async () => {
    const fresh = await prisma.user.create({
      data: { email: `link-${runId}@exemplo.com`, name: 'Link Teste' },
    });
    createdUserIds.push(fresh.id);

    expect(await linkGoogleToUser(fresh.id, googleInfo(`${SUB_PREFIX}-link`, fresh.email))).toBe(
      'linked',
    );
    // mesmo sub, mesmo usuário → linked (idempotente)
    expect(await linkGoogleToUser(fresh.id, googleInfo(`${SUB_PREFIX}-link`, fresh.email))).toBe(
      'linked',
    );

    const row = await prisma.user.findUniqueOrThrow({ where: { id: fresh.id } });
    expect(row.googleId).toBe(`${SUB_PREFIX}-link`);
  });

  it('sub já vinculado a OUTRO usuário → taken (googleId é único global)', async () => {
    const other = await prisma.user.create({
      data: { email: `link-2-${runId}@exemplo.com`, name: 'Link Teste 2' },
    });
    createdUserIds.push(other.id);

    expect(
      await linkGoogleToUser(other.id, googleInfo(`${SUB_PREFIX}-existente`, other.email)),
    ).toBe('taken');
    const row = await prisma.user.findUniqueOrThrow({ where: { id: other.id } });
    expect(row.googleId).toBeNull();
  });
});
