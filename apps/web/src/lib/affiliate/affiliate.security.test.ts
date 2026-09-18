/**
 * Segurança do sistema de afiliados (spec §31–§36): IDOR entre afiliados,
 * escalação de privilégio (papel de tenant NUNCA vira SUPER_ADMIN),
 * mass assignment no saque (valor SEMPRE calculado no servidor, corpo
 * ignorado por construção), ownership da chave PIX e isolamento
 * multi-tenant nas listas (com nome do indicado mascarado — anti-XSS/
 * LGPD no payload da API).
 *
 * Banco REAL (projeto `security` do Vitest, globalSetup exige Postgres).
 * Mocks mínimos: `server-only` e `@/lib/auth` (a sessão real é coberta
 * pelos testes de login; aqui controlamos o usuário da sessão por teste
 * para provar que TODA autorização deriva da sessão — nunca do corpo).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { prisma } from '@smartatende/database';
import { GET as getAdminUsers } from '@/app/api/admin/users/route';
import { GET as getCommissions } from '@/app/api/affiliate/commissions/route';
import { GET as getPayouts, POST as postPayouts } from '@/app/api/affiliate/payouts/route';
import { POST as postCancelPayout } from '@/app/api/affiliate/payouts/[id]/cancel/route';
import {
  createAffiliate,
  PixKeyError,
  updateAffiliatePixKey,
} from '@/lib/affiliate/affiliate-core';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const VALID_CPF = '52998224725';

let tenantAId = '';
let tenantBId = '';
let userAId = '';
let userBId = '';
let userPlainId = '';
let affiliateAId = '';
let affiliateBId = '';
let payoutAId = '';
/** Nome completo do indicado — as listas DEVEM mascarar para `Indicado ****`. */
let referredName = '';

type SessionOpts = {
  globalRole?: 'SUPER_ADMIN' | null;
  tenantId?: string;
  role?: string;
};

function sessionFixture(userId: string, opts: SessionOpts = {}) {
  return {
    id: userId,
    name: `User ${userId.slice(0, 4)}`,
    email: `affsec-${runId}-${userId.slice(0, 4)}@teste.local`,
    avatarUrl: null,
    globalRole: opts.globalRole ?? null,
    tenant: {
      id: opts.tenantId ?? tenantAId,
      slug: `affsec-${runId}`,
      name: 'AffSec Tenant',
      role: opts.role ?? 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function jsonRequest(path: string, method = 'GET', body?: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar a chave PIX.');
  }
  const starter = await prisma.plan.findUnique({ where: { code: 'STARTER' } });
  if (!starter) throw new Error('Seed ausente — rode `npm run db:seed` antes dos testes.');

  const [tenantA, tenantB] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `affsec-a-${runId}`, name: 'AffSec Tenant A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `affsec-b-${runId}`, name: 'AffSec Tenant B', planId: starter.id },
    }),
  ]);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;

  referredName = `Indicado ${runId} Da Silva`;
  const [userA, userB, userPlain] = await Promise.all([
    prisma.user.create({
      data: { email: `affsec-a-${runId}@teste.local`, name: 'Afiliado A', passwordHash: null },
    }),
    prisma.user.create({
      data: { email: `affsec-b-${runId}@teste.local`, name: 'Afiliado B', passwordHash: null },
    }),
    prisma.user.create({
      data: { email: `affsec-c-${runId}@teste.local`, name: referredName, passwordHash: null },
    }),
  ]);
  userAId = userA.id;
  userBId = userB.id;
  userPlainId = userPlain.id;

  const [affiliateA, affiliateB] = await Promise.all([
    createAffiliate(userAId),
    createAffiliate(userBId),
  ]);
  affiliateAId = affiliateA.id;
  affiliateBId = affiliateB.id;

  // Chave PIX de A (pré-requisito do saque). A ownership dela é o alvo do
  // teste "B não altera a chave de A".
  await updateAffiliatePixKey({
    userId: userAId,
    affiliateId: affiliateAId,
    type: 'CPF',
    value: VALID_CPF,
    authSecret: AUTH_SECRET,
  });

  // Indicação convertida de A + assinatura + comissão AVAILABLE de R$ 100.
  const subscription = await prisma.subscription.create({
    data: {
      tenantId: tenantAId,
      planId: starter.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    },
  });
  const referral = await prisma.referral.create({
    data: {
      affiliateId: affiliateAId,
      visitorHash: `vis-sec-${runId}`,
      referredUserId: userPlainId,
      tenantId: tenantAId,
      status: 'CONVERTED',
      signedUpAt: new Date(),
      convertedAt: new Date(),
    },
  });
  await prisma.affiliateCommission.create({
    data: {
      affiliateId: affiliateAId,
      referralId: referral.id,
      subscriptionId: subscription.id,
      sourceEventId: `evt-sec-${runId}`,
      amountCents: 10_000,
      status: 'AVAILABLE',
      approvedAt: new Date(),
    },
  });
});

afterAll(async () => {
  // Limpeza: remove apenas o que este teste criou (runId único em tudo).
  const affiliateIds = [affiliateAId, affiliateBId].filter(Boolean);
  const userIds = [userAId, userBId, userPlainId].filter(Boolean);
  await prisma.affiliatePayout.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
  await prisma.affiliateCommission.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
  await prisma.referral.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
  await prisma.affiliateClick.deleteMany({ where: { affiliateId: { in: affiliateIds } } });
  await prisma.affiliatePixKeyHistory.deleteMany({
    where: { affiliateId: { in: affiliateIds } },
  });
  await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.subscription.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
  await prisma.affiliate.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

describe('mass assignment: valor do saque nunca vem do cliente', () => {
  it('POST /api/affiliate/payouts ignora o corpo por construção — saldo integral do servidor', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(userAId));

    // O handler NEM recebe Request (POST() sem parâmetros): mesmo enviando
    // amountCents=1 e affiliateId de B, o saque sai com o saldo REAL de A.
    const attackerBody = { amountCents: 1, affiliateId: affiliateBId, status: 'PAID' };
    const response = await (postPayouts as unknown as (req: Request) => Promise<Response>)(
      jsonRequest('/api/affiliate/payouts', 'POST', attackerBody),
    );

    expect(response.status).toBe(200);
    const json = await readJson(response);
    expect(json.amountCents).toBe(10_000); // saldo integral (R$ 100), NUNCA 1
    payoutAId = String(json.payoutId);

    // O saque pertence a A (sessão), não a B nem a qualquer valor do corpo.
    const payout = await prisma.affiliatePayout.findUniqueOrThrow({
      where: { id: payoutAId },
    });
    expect(payout.affiliateId).toBe(affiliateAId);
    expect(payout.amountCents).toBe(10_000);
    expect(payout.status).toBe('REQUESTED');
  });

  it('uuid inválido no cancel → 404 e nada muda', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(userAId));
    const response = await postCancelPayout(
      jsonRequest('/api/affiliate/payouts/abc/cancel', 'POST'),
      {
        params: Promise.resolve({ id: 'abc' }),
      },
    );
    expect(response.status).toBe(404);
    expect(
      (await prisma.affiliatePayout.findUniqueOrThrow({ where: { id: payoutAId } })).status,
    ).toBe('REQUESTED');
  });
});

describe('IDOR: afiliado B jamais enxerga ou altera dados de A', () => {
  it('B não lista o saque de A (lista escopada pela sessão)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(userBId, { tenantId: tenantBId }));
    const response = await getPayouts(jsonRequest('/api/affiliate/payouts?status=REQUESTED'));
    expect(response.status).toBe(200);
    const json = await readJson(response);
    expect(json.total).toBe(0);
    expect(json.rows).toEqual([]);
  });

  it('B não cancela o saque de A → 404, e o saque segue REQUESTED', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(userBId, { tenantId: tenantBId }));
    const response = await postCancelPayout(
      jsonRequest(`/api/affiliate/payouts/${payoutAId}/cancel`, 'POST'),
      { params: Promise.resolve({ id: payoutAId }) },
    );
    expect(response.status).toBe(404);

    const payout = await prisma.affiliatePayout.findUniqueOrThrow({
      where: { id: payoutAId },
    });
    expect(payout.status).toBe('REQUESTED'); // intocado
    // Comissão continua reservada no saque de A.
    const commission = await prisma.affiliateCommission.findFirstOrThrow({
      where: { affiliateId: affiliateAId },
    });
    expect(commission.payoutId).toBe(payoutAId);
  });

  it('B não altera a chave PIX de A (ownership por userId)', async () => {
    await expect(
      updateAffiliatePixKey({
        userId: userBId,
        affiliateId: affiliateAId,
        type: 'CPF',
        value: VALID_CPF,
        authSecret: AUTH_SECRET,
      }),
    ).rejects.toThrow(PixKeyError);

    const affiliateA = await prisma.affiliate.findUniqueOrThrow({ where: { id: affiliateAId } });
    expect(affiliateA.pixKeyType).toBe('CPF'); // chave original intacta
    expect(affiliateA.pixKeyEncrypted).not.toContain(VALID_CPF);
  });
});

describe('escalação de privilégio: papéis de tenant nunca abrem /admin', () => {
  it('sem sessão → 401 nas APIs do afiliado e do admin', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    expect((await getPayouts(jsonRequest('/api/affiliate/payouts'))).status).toBe(401);
    expect(
      (
        await (postPayouts as unknown as (req: Request) => Promise<Response>)(
          jsonRequest('/api/affiliate/payouts', 'POST'),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await postCancelPayout(jsonRequest('/api/affiliate/payouts/x/cancel', 'POST'), {
          params: Promise.resolve({ id: 'x' }),
        })
      ).status,
    ).toBe(401);
    expect((await getAdminUsers(jsonRequest('/api/admin/users'))).status).toBe(401);
  });

  it('OWNER de tenant sem afiliação → 403 nas APIs do afiliado', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(userPlainId));
    expect((await getPayouts(jsonRequest('/api/affiliate/payouts'))).status).toBe(403);
  });

  it('afiliado comum (globalRole null) → 403 na API do admin', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(userAId));
    const response = await getAdminUsers(jsonRequest('/api/admin/users'));
    expect(response.status).toBe(403);
    expect(((await readJson(response)).error as string | undefined)?.toLowerCase()).toContain(
      'negado',
    );
  });

  it('SUPER_ADMIN → 200 na API do admin (controle positivo)', async () => {
    authMock.getCurrentUser.mockResolvedValue(
      sessionFixture(userAId, { globalRole: 'SUPER_ADMIN' }),
    );
    expect((await getAdminUsers(jsonRequest('/api/admin/users'))).status).toBe(200);
  });
});

describe('isolamento multi-tenant e mascaramento nas listas', () => {
  it('comissões de A não vazam para B; nome do indicado sai mascarado', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(userBId, { tenantId: tenantBId }));
    const responseB = await getCommissions(jsonRequest('/api/affiliate/commissions'));
    expect(responseB.status).toBe(200);
    const jsonB = await readJson(responseB);
    expect(jsonB.total).toBe(0);
    expect(jsonB.rows).toEqual([]);

    authMock.getCurrentUser.mockResolvedValue(sessionFixture(userAId));
    const responseA = await getCommissions(jsonRequest('/api/affiliate/commissions'));
    expect(responseA.status).toBe(200);
    const jsonA = await readJson(responseA);
    expect(jsonA.total).toBe(1);

    // Anti-XSS/LGPD: o payload NUNCA contém o nome completo do indicado.
    const row = (jsonA.rows as Array<{ referral?: { referredUser?: { name?: string } } }>)[0];
    const masked = row?.referral?.referredUser?.name;
    expect(masked).toBe('Indicado ****');
    expect(masked).not.toContain(runId);
    expect(JSON.stringify(jsonA)).not.toContain(referredName);
  });
});
