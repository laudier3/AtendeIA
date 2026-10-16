/**
 * Segurança das campanhas (Fase 8, spec §30/§31/§32/§35): opt-out por
 * controlador (descadastro de A nunca bloqueia B), rate limit por tenant
 * (estouro de A não vaza para B), auditoria de envio sem e-mails/conteúdo
 * e consentimento obrigatório no schema (LGPD §12).
 *
 * Banco REAL (projeto `security`, globalSetup exige Postgres + Redis).
 * Mailer com chaves FALSAS + fila MOCKADA (enqueueEmail → true): a lógica
 * completa roda sem tocar a fila real `emails` nem a rede — nenhum fetch.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const queueMock = vi.hoisted(() => ({ enqueueEmail: vi.fn() }));
vi.mock('@/lib/email/queue', () => queueMock);

import { prisma } from '@smartatende/database';
import { campaignSchema } from '@smartatende/validation';
import { dispatchCampaign } from '@/lib/email/campaigns';
import { emailHash } from '@/lib/email/tokens';
import { checkCampaignRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit';

const runId = randomUUID().slice(0, 8);
const ORIGINAL_RESEND_KEY = process.env.RESEND_API_KEY ?? null;
const ORIGINAL_RESEND_FROM = process.env.RESEND_FROM ?? null;

let planId = '';
let tenantAId = '';
let tenantBId = '';
let tenantCId = ''; // só para o teste de rate limit (contador zerado próprio)
let userAId = '';
let userBId = '';

beforeAll(async () => {
  queueMock.enqueueEmail.mockResolvedValue(true);
  process.env.RESEND_API_KEY = `re_teste_${runId}`;
  process.env.RESEND_FROM = 'smartatende Teste <no-reply@teste.local>';

  // Plano próprio com cota folgada — o teste de limite mensal não interfere
  // nos despachos de segurança (que focam opt-out/isolamento).
  // active:false — fixture nunca aparece no catálogo (landing/painel).
  const plan = await prisma.plan.create({
    data: {
      code: `sec-camp-${runId}`,
      name: 'Security Campaign Plan',
      priceCents: 0,
      currency: 'BRL',
      limits: { campaignsPerMonth: 5 },
      active: false,
    },
  });
  planId = plan.id;

  const [tenantA, tenantB, tenantC] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `sec-camp-a-${runId}`, name: 'Tenant A', planId },
    }),
    prisma.tenant.create({
      data: { slug: `sec-camp-b-${runId}`, name: 'Tenant B', planId },
    }),
    prisma.tenant.create({
      data: { slug: `sec-camp-c-${runId}`, name: 'Tenant C', planId },
    }),
  ]);
  tenantAId = tenantA.id;
  tenantBId = tenantB.id;
  tenantCId = tenantC.id;

  const [userA, userB] = await Promise.all([
    prisma.user.create({ data: { email: `sec-owner-a-${runId}@teste.local`, name: 'Owner A' } }),
    prisma.user.create({ data: { email: `sec-owner-b-${runId}@teste.local`, name: 'Owner B' } }),
  ]);
  userAId = userA.id;
  userBId = userB.id;
  await Promise.all([
    prisma.userTenant.create({ data: { userId: userA.id, tenantId: tenantA.id, role: 'OWNER' } }),
    prisma.userTenant.create({ data: { userId: userB.id, tenantId: tenantB.id, role: 'OWNER' } }),
  ]);
});

afterAll(async () => {
  for (const tenant of [tenantAId, tenantBId, tenantCId]) {
    await prisma.campaign.deleteMany({ where: { tenantId: tenant } }); // cascata recipients
    await prisma.marketingOptOut.deleteMany({ where: { tenantId: tenant } });
    await prisma.emailLog.deleteMany({ where: { tenantId: tenant } });
    await prisma.auditLog.deleteMany({ where: { tenantId: tenant } });
    await prisma.userTenant.deleteMany({ where: { tenantId: tenant } });
  }
  await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId, tenantCId] } } });
  await prisma.plan.deleteMany({ where: { id: planId } });
  if (ORIGINAL_RESEND_KEY === null) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = ORIGINAL_RESEND_KEY;
  if (ORIGINAL_RESEND_FROM === null) delete process.env.RESEND_FROM;
  else process.env.RESEND_FROM = ORIGINAL_RESEND_FROM;
  await prisma.$disconnect();
});

describe('campanhas — segurança', () => {
  it('opt-out de A não bloqueia B: controle por controlador (LGPD §32)', async () => {
    const sharedEmail = `sec-shared-${runId}@teste.local`;

    // O MESMO e-mail pediu descadastro apenas no tenant A.
    await prisma.marketingOptOut.create({
      data: { tenantId: tenantAId, emailHash: emailHash(sharedEmail) },
    });

    const resultA = await dispatchCampaign({
      tenantId: tenantAId,
      userId: userAId,
      subject: 'Campanha A',
      content: 'x',
      emails: [sharedEmail],
      ip: '10.0.1.1',
    });
    expect(resultA).toEqual({ sent: 0, optedOut: 1 });

    // No tenant B o mesmo e-mail NÃO tem opt-out — envio normal.
    const resultB = await dispatchCampaign({
      tenantId: tenantBId,
      userId: userBId,
      subject: 'Campanha B',
      content: 'x',
      emails: [sharedEmail],
      ip: '10.0.1.2',
    });
    expect(resultB).toEqual({ sent: 1, optedOut: 0 });

    const logsB = await prisma.emailLog.findMany({
      where: { tenantId: tenantBId, template: 'MARKETING' },
    });
    expect(logsB).toHaveLength(1);
    expect(logsB[0]?.to).toBe(sharedEmail);

    expect(
      await prisma.emailLog.count({ where: { tenantId: tenantAId, template: 'MARKETING' } }),
    ).toBe(0);
  });

  it('rate limit de campanha é por tenant: estouro de A não vaza para B', async () => {
    // Tenant C dedicado (contador zerado): 5 chamadas passam, a 6ª estoura.
    for (let i = 0; i < 5; i++) {
      await checkCampaignRateLimit(tenantCId);
    }
    await expect(checkCampaignRateLimit(tenantCId)).rejects.toBeInstanceOf(
      FixedWindowRateLimitError,
    );

    // B (e nenhum outro tenant) é afetado pelo estouro de C.
    await expect(checkCampaignRateLimit(tenantBId)).resolves.toBeUndefined();
  });

  it('audit de envio nunca carrega e-mails nem conteúdo (spec §31)', async () => {
    const email1 = `sec-e1-${runId}@teste.local`;
    const email2 = `sec-e2-${runId}@teste.local`;
    const subject = 'Assunto privado';
    const content = 'Conteúdo que não pode vazar para a trilha';

    const result = await dispatchCampaign({
      tenantId: tenantBId,
      userId: userBId,
      subject,
      content,
      emails: [email1, email2],
      ip: '10.0.1.3',
    });
    expect(result.sent).toBe(2);

    // Mais recente: os testes anteriores também auditam envios do tenant B.
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: tenantBId, action: 'campaign.send' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit.metadata).toMatchObject({ recipientCount: 2 });

    const auditJson = JSON.stringify(audit);
    expect(auditJson).not.toContain(email1);
    expect(auditJson).not.toContain(email2);
    expect(auditJson).not.toContain(subject);
    expect(auditJson).not.toContain(content);
  });

  it('consentimento é obrigatório no schema (LGPD §12)', () => {
    const base = { subject: 'Assunto', content: 'Conteúdo', recipients: 'a@b.com' };

    expect(campaignSchema.safeParse(base).success).toBe(false);
    expect(campaignSchema.safeParse({ ...base, consent: 'on' }).success).toBe(true);
  });
});
