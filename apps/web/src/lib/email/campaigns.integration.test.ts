/**
 * Integração de campanhas (Fase 8, spec §30/§32/§35): banco REAL.
 * Mailer CONFIGURADO com chaves FALSAS + fila MOCKADA (enqueueEmail → true):
 * a lógica completa roda de verdade (rate limit, limite mensal do plano,
 * filtro de opt-out, transação Campaign+Recipients, audit, EmailLog PENDING
 * por destinatário) sem tocar a fila real `emails` (que pertence ao teste
 * do email-flow) nem a rede — nenhum fetch. O descadastro é exercitado na
 * rota REAL /api/descadastro com token conhecido (o token cru nunca está
 * no banco — só o sha256 — então o teste monta o destinatário direto).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const queueMock = vi.hoisted(() => ({ enqueueEmail: vi.fn() }));
vi.mock('@/lib/email/queue', () => queueMock);

import { prisma } from '@smartatende/database';
import { GET } from '@/app/api/descadastro/route';
import { CampaignMonthlyLimitError, dispatchCampaign } from '@/lib/email/campaigns';
import { MailerNotConfiguredError } from '@/lib/email/config';
import { emailHash, hashToken } from '@/lib/email/tokens';

const runId = randomUUID().slice(0, 8);
const ORIGINAL_RESEND_KEY = process.env.RESEND_API_KEY ?? null;
const ORIGINAL_RESEND_FROM = process.env.RESEND_FROM ?? null;
const FAKE_RESEND_KEY = `re_teste_${runId}`;
const FAKE_RESEND_FROM = 'smartatende Teste <no-reply@teste.local>';

let tenantId = '';
let planId = '';
let userId = '';

function restoreEnv(): void {
  if (ORIGINAL_RESEND_KEY === null) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = ORIGINAL_RESEND_KEY;
  if (ORIGINAL_RESEND_FROM === null) delete process.env.RESEND_FROM;
  else process.env.RESEND_FROM = ORIGINAL_RESEND_FROM;
}

beforeAll(async () => {
  // Fila mockada devolve true: o serviço grava EmailLog PENDING e NUNCA
  // enfileira (a fila real `emails` pertence ao teste do email-flow).
  queueMock.enqueueEmail.mockResolvedValue(true);
  process.env.RESEND_API_KEY = FAKE_RESEND_KEY;
  process.env.RESEND_FROM = FAKE_RESEND_FROM;

  // Plano próprio do teste: 2 campanhas/mês (teste de limite determinístico).
  // active:false — fixture nunca entra no catálogo (landing/painel), mesmo
  // se uma execução interrompida vazar a linha (incidente "Offer Plan").
  const plan = await prisma.plan.create({
    data: {
      code: `camp-${runId}`,
      name: 'Campaign Test Plan',
      priceCents: 0,
      currency: 'BRL',
      limits: { campaignsPerMonth: 2 },
      active: false,
    },
  });
  planId = plan.id;

  const tenant = await prisma.tenant.create({
    data: { slug: `camp-${runId}`, name: 'Campaign Tenant', planId },
  });
  tenantId = tenant.id;

  const user = await prisma.user.create({
    data: { email: `camp-owner-${runId}@teste.local`, name: 'Campaign Owner' },
  });
  userId = user.id;
  await prisma.userTenant.create({
    data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' },
  });
});

afterAll(async () => {
  await prisma.campaign.deleteMany({ where: { tenantId } }); // cascata em recipients
  await prisma.marketingOptOut.deleteMany({ where: { tenantId } });
  await prisma.emailLog.deleteMany({ where: { tenantId } });
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.userTenant.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.plan.deleteMany({ where: { id: planId } });
  restoreEnv();
  await prisma.$disconnect();
});

describe('campanhas — integração', () => {
  it('sem mailer configurado falha-fechado honesto e nada persiste', async () => {
    const campaignsBefore = await prisma.campaign.count({ where: { tenantId } });
    const logsBefore = await prisma.emailLog.count({ where: { tenantId } });

    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM;
    try {
      await expect(
        dispatchCampaign({
          tenantId,
          userId,
          subject: 'Não deve sair',
          content: 'x',
          emails: [`a-${runId}@teste.local`],
          ip: '10.0.0.1',
        }),
      ).rejects.toBeInstanceOf(MailerNotConfiguredError);
    } finally {
      process.env.RESEND_API_KEY = FAKE_RESEND_KEY;
      process.env.RESEND_FROM = FAKE_RESEND_FROM;
    }

    expect(await prisma.campaign.count({ where: { tenantId } })).toBe(campaignsBefore);
    expect(await prisma.emailLog.count({ where: { tenantId } })).toBe(logsBefore);
  });

  it('divide destinatários pelo opt-out prévio: só os válidos viram destinatário', async () => {
    const emailA = `camp-a-${runId}@teste.local`;
    const emailB = `camp-b-${runId}@teste.local`;

    await prisma.marketingOptOut.create({
      data: { tenantId, emailHash: emailHash(emailB) },
    });

    const result = await dispatchCampaign({
      tenantId,
      userId,
      subject: 'Assunto de teste',
      content: 'Conteúdo da campanha.',
      emails: [emailA, emailB],
      ip: '10.0.0.2',
    });
    expect(result).toEqual({ sent: 1, optedOut: 1 });

    // Opted-out nunca vira linha de destinatário (LGPD §32).
    const campaign = await prisma.campaign.findFirstOrThrow({
      where: { tenantId, subject: 'Assunto de teste' },
    });
    const recipients = await prisma.campaignRecipient.findMany({
      where: { campaignId: campaign.id },
    });
    expect(recipients).toHaveLength(1);
    expect(recipients[0]?.email).toBe(emailA);
    expect(recipients[0]?.consentedAt).not.toBeNull();
    // Banco guarda APENAS o sha256 do token de descadastro (spec §31).
    expect(recipients[0]?.optOutTokenHash).toMatch(/^[0-9a-f]{64}$/);

    // EmailLog MARKETING por destinatário válido (PENDING — fila mockada).
    const logs = await prisma.emailLog.findMany({
      where: { tenantId, template: 'MARKETING' },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.to).toBe(emailA);
    expect(logs[0]?.status).toBe('PENDING');

    // Audit com contagem apenas — nenhum e-mail/conteúdo na trilha.
    const audits = await prisma.auditLog.findMany({
      where: { tenantId, action: 'campaign.send' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata).toMatchObject({ recipientCount: 1 });
    expect(JSON.stringify(audits)).not.toContain(emailA);
    expect(JSON.stringify(audits)).not.toContain(emailB);
  });

  it('todos com opt-out: resultado honesto sem criar campanha nem logs', async () => {
    // emailB já tem opt-out registrado no teste anterior.
    const emailB = `camp-b-${runId}@teste.local`;
    const campaignsBefore = await prisma.campaign.count({ where: { tenantId } });
    const logsBefore = await prisma.emailLog.count({
      where: { tenantId, template: 'MARKETING' },
    });

    const result = await dispatchCampaign({
      tenantId,
      userId,
      subject: 'Só opt-out',
      content: 'x',
      emails: [emailB],
      ip: '10.0.0.3',
    });
    expect(result).toEqual({ sent: 0, optedOut: 1 });

    // Nada criado — a cota mensal também não é consumida.
    expect(await prisma.campaign.count({ where: { tenantId } })).toBe(campaignsBefore);
    expect(await prisma.emailLog.count({ where: { tenantId, template: 'MARKETING' } })).toBe(
      logsBefore,
    );
  });

  it('limite mensal do plano bloqueia com erro honesto (spec §40)', async () => {
    const emailC = `camp-c-${runId}@teste.local`;

    // 2ª campanha do mês (limite do plano de teste = 2): ok.
    const ok = await dispatchCampaign({
      tenantId,
      userId,
      subject: 'Dentro da cota',
      content: 'x',
      emails: [emailC],
      ip: '10.0.0.4',
    });
    expect(ok.sent).toBe(1);

    // 3ª: limite mensal estourado — erro honesto, nada persiste.
    await expect(
      dispatchCampaign({
        tenantId,
        userId,
        subject: 'Fora da cota',
        content: 'x',
        emails: [emailC],
        ip: '10.0.0.5',
      }),
    ).rejects.toBeInstanceOf(CampaignMonthlyLimitError);
  });

  it('GET /api/descadastro com token real: opt-out persistido + audit sem PII', async () => {
    const email = `camp-route-${runId}@teste.local`;
    const token = randomUUID().replace(/-/g, '');

    const campaign = await prisma.campaign.create({
      data: {
        tenantId,
        subject: 'Campanha da rota',
        content: 'x',
        status: 'SENT',
        sentAt: new Date(),
        sentBy: userId,
      },
    });
    const recipient = await prisma.campaignRecipient.create({
      data: {
        campaignId: campaign.id,
        email,
        consentedAt: new Date(),
        optOutTokenHash: hashToken(token),
        status: 'PENDING',
      },
    });

    const response = await GET(new Request(`http://localhost/api/descadastro?token=${token}`));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/descadastro-confirmado?status=ok');

    const optOut = await prisma.marketingOptOut.findUnique({
      where: { tenantId_emailHash: { tenantId, emailHash: emailHash(email) } },
    });
    expect(optOut).not.toBeNull();

    const updated = await prisma.campaignRecipient.findUniqueOrThrow({
      where: { id: recipient.id },
    });
    expect(updated.status).toBe('OPTED_OUT');

    const audits = await prisma.auditLog.findMany({
      where: { tenantId, action: 'marketing.optout' },
    });
    expect(audits).toHaveLength(1);
    // Audit sem PII: nem o e-mail, nem o token cru (spec §31).
    expect(JSON.stringify(audits)).not.toContain(email);
    expect(JSON.stringify(audits)).not.toContain(token);
    expect(JSON.stringify(updated)).not.toContain(token);

    // Idempotente: reabrir o link confirma de novo sem efeito extra.
    const optOutsAfterFirst = await prisma.marketingOptOut.count({ where: { tenantId } });
    await GET(new Request(`http://localhost/api/descadastro?token=${token}`));
    expect(await prisma.marketingOptOut.count({ where: { tenantId } })).toBe(optOutsAfterFirst);
  });

  it('GET /api/descadastro com token inválido ou ausente redireciona sem criar nada', async () => {
    const optsBefore = await prisma.marketingOptOut.count({ where: { tenantId } });

    const bad = await GET(new Request('http://localhost/api/descadastro?token=token-inexistente'));
    expect(bad.status).toBe(307);
    expect(bad.headers.get('location')).toContain('/descadastro-confirmado?status=invalido');

    const missing = await GET(new Request('http://localhost/api/descadastro'));
    expect(missing.status).toBe(307);
    expect(missing.headers.get('location')).toContain('/descadastro-confirmado?status=invalido');

    expect(await prisma.marketingOptOut.count({ where: { tenantId } })).toBe(optsBefore);
  });

  it('link da biblioteca entra como snapshot na campanha de e-mail', async () => {
    // Tenant/próprio plano: a cota do tenant compartilhado do arquivo
    // (2/mês) já está esgotada pelos testes anteriores. O plano nasce
    // active:false — fixture de teste NUNCA pode aparecer no catálogo
    // (landing/painel) mesmo se uma execução interrompida vazar a linha.
    const plan = await prisma.plan.create({
      data: {
        code: `camp-offer-${runId}`,
        name: 'Offer Plan',
        priceCents: 0,
        currency: 'BRL',
        limits: { campaignsPerMonth: 5 },
        active: false,
      },
    });
    const tenant = await prisma.tenant.create({
      data: { slug: `camp-offer-${runId}`, name: 'Offer Tenant', planId: plan.id },
    });
    const owner = await prisma.user.create({
      data: { name: 'Offer Owner', email: `camp-offer-${runId}@teste.local` },
    });
    await prisma.userTenant.create({
      data: { userId: owner.id, tenantId: tenant.id, role: 'OWNER' },
    });

    try {
      const email = `camp-offer-${runId}@teste.local`;
      const site = await prisma.site.create({
        data: {
          tenantId: tenant.id,
          url: `https://email-oferta-${runId}.example.com`,
          kind: 'ECOMMERCE',
          title: 'Loja',
        },
      });
      const siteOffer = await prisma.siteOffer.create({
        data: {
          siteId: site.id,
          kind: 'PRODUCT',
          name: 'Tênis da campanha',
          url: `${site.url}/p/1`,
          priceLabel: 'R$ 199,90',
          isChosen: true,
        },
      });

      const result = await dispatchCampaign({
        tenantId: tenant.id,
        userId: owner.id,
        subject: 'Oferta com link',
        content: 'Confira!',
        emails: [email],
        ip: '10.0.0.9',
        offer: {
          id: siteOffer.id, // FK real: o snapshot referencia a oferta da biblioteca
          kind: 'PRODUCT',
          title: 'Tênis da campanha',
          url: `${site.url}/p/1`,
          imageUrl: null,
          priceLabel: 'R$ 199,90',
        },
      });
      expect(result.sent).toBe(1);

      const campaign = await prisma.campaign.findFirstOrThrow({
        where: { tenantId: tenant.id, subject: 'Oferta com link' },
      });
      expect(campaign).toMatchObject({
        channel: 'EMAIL',
        offerTitle: 'Tênis da campanha',
        offerPriceLabel: 'R$ 199,90',
        offerUrl: `${site.url}/p/1`,
      });
    } finally {
      // Limpeza SEMPRE (mesmo com falha no meio): o afterAll do arquivo
      // não cobre este tenant, e linha vazada de teste já apareceu como
      // plano no catálogo do painel (incidente "Offer Plan").
      await prisma.site.deleteMany({ where: { tenantId: tenant.id } });
      await prisma.campaign.deleteMany({ where: { tenantId: tenant.id } });
      await prisma.emailLog.deleteMany({ where: { tenantId: tenant.id } });
      await prisma.auditLog.deleteMany({ where: { tenantId: tenant.id } });
      await prisma.userTenant.deleteMany({ where: { tenantId: tenant.id } });
      await prisma.user.deleteMany({ where: { id: owner.id } });
      await prisma.tenant.deleteMany({ where: { id: tenant.id } });
      await prisma.plan.deleteMany({ where: { id: plan.id } });
    }
  });
});
