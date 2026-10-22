/**
 * Segurança do servidor de campanhas (Fase 9): isolamento de tenant
 * (contatos/ofertas de OUTRO tenant nunca entram — anti-IDOR), audit SEM
 * PII, rate limit 5/h, cota mensal unificada, janela de agendamento
 * (+5min..+30d) e filtro de opt-out ANTES da criação. Postgres e Redis
 * reais; a fila de campanhas recebe os jobs e o cleanup os remove.
 *
 * Projeto `security` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

// campaigns-server tem 'import server-only' (só existe dentro do Next).
vi.mock('server-only', () => ({}));

import {
  addDaysToDate,
  getBrazilDateParts,
  minutesToTimeLabel,
} from '@/lib/agenda/scheduling-core';
import { FixedWindowRateLimitError } from '@/lib/rate-limit';
import { removeCampaignJob } from '@/lib/whatsapp/campaign-queue';
import {
  CampaignMonthlyLimitError,
  CampaignScheduleError,
  cancelWhatsAppCampaign,
  getCampaignReport,
  scheduleWhatsAppCampaign,
} from '@/lib/whatsapp/campaigns-server';
import { registerWhatsAppOptOut } from '@/lib/whatsapp/marketing-opt-out';

const runId = randomUUID().slice(0, 8);
const NOW = new Date('2026-09-30T15:00:00Z'); // 12:00 BRT

const tenantIds: string[] = [];
const userIds: string[] = [];
const queuedCampaignIds: string[] = [];
let businessPlanId = '';
let starterPlanId = '';
let counter = 0;

/** Tenant novo POR TESTE: a chave do rate limit (5/h) é por tenant. */
async function makeTenant(planCode: 'BUSINESS' | 'STARTER') {
  counter += 1;
  const planId = planCode === 'BUSINESS' ? businessPlanId : starterPlanId;
  const tenant = await prisma.tenant.create({
    data: { slug: `sec-camp-${counter}-${runId}`, name: 'Security Tenant', planId },
  });
  tenantIds.push(tenant.id);
  const user = await prisma.user.create({
    data: { name: 'Dono', email: `sec-camp-${counter}-${runId}@exemplo.com` },
  });
  userIds.push(user.id);
  await prisma.userTenant.create({ data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' } });
  return { tenantId: tenant.id, userId: user.id };
}

async function makeContact(tenantId: string, suffix: number) {
  return prisma.contact.create({
    data: {
      tenantId,
      name: `Contato ${suffix}`,
      phone: `55119${String(suffix).padStart(8, '0')}`,
      type: 'LEAD',
    },
  });
}

async function makeSiteOffer(tenantId: string, suffix: number) {
  const site = await prisma.site.create({
    data: {
      tenantId,
      url: `https://loja-${suffix}-${runId}.example.com`,
      kind: 'ECOMMERCE',
      title: 'Loja',
    },
  });
  return prisma.siteOffer.create({
    data: {
      siteId: site.id,
      kind: 'PRODUCT',
      name: 'Produto Teste',
      url: `${site.url}/p/1`,
      isChosen: true,
    },
  });
}

/** Data/hora de Brasília `aheadMinutes` à frente de `now` (ou atrás). */
function scheduleIn(now: Date, aheadMinutes: number) {
  const target = new Date(now.getTime() + aheadMinutes * 60_000);
  const parts = getBrazilDateParts(target);
  return { scheduleDate: parts.date, scheduleTime: minutesToTimeLabel(parts.minutes) };
}

async function scheduleOk(
  tenantId: string,
  userId: string,
  input: Parameters<typeof scheduleWhatsAppCampaign>[2],
  now = NOW,
) {
  const result = await scheduleWhatsAppCampaign(tenantId, userId, input, now);
  queuedCampaignIds.push(result.campaignId);
  return result;
}

beforeAll(async () => {
  businessPlanId = (await prisma.plan.findUniqueOrThrow({ where: { code: 'BUSINESS' } })).id;
  starterPlanId = (await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } })).id;
});

afterAll(async () => {
  await Promise.all(queuedCampaignIds.map((id) => removeCampaignJob(id)));
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('campaigns-server: isolamento de tenant (anti-IDOR)', () => {
  it('contatos de OUTRO tenant são descartados silenciosamente', async () => {
    const a = await makeTenant('BUSINESS');
    const b = await makeTenant('BUSINESS');
    const contactA = await makeContact(a.tenantId, 1);
    const contactB = await makeContact(b.tenantId, 2);
    const offer = await makeSiteOffer(a.tenantId, 1);

    const result = await scheduleOk(a.tenantId, a.userId, {
      contactIds: [contactA.id, contactB.id],
      offerId: offer.id,
      content: 'Oferta da semana!',
      ...scheduleIn(NOW, 60),
    });

    expect(result.recipientCount).toBe(1); // só o contato DO tenant A
    const rows = await prisma.campaignRecipient.findMany({
      where: { campaignId: result.campaignId },
      select: { contactId: true },
    });
    expect(rows.map((row) => row.contactId)).toEqual([contactA.id]);
  });

  it('só ids estrangeiros → erro honesto (nenhuma linha criada)', async () => {
    const a = await makeTenant('BUSINESS');
    const b = await makeTenant('BUSINESS');
    const contactB = await makeContact(b.tenantId, 3);
    const offer = await makeSiteOffer(a.tenantId, 2);

    await expect(
      scheduleWhatsAppCampaign(
        a.tenantId,
        a.userId,
        { contactIds: [contactB.id], offerId: offer.id, content: 'x', ...scheduleIn(NOW, 60) },
        NOW,
      ),
    ).rejects.toThrow(CampaignScheduleError);
    expect(await prisma.campaign.count({ where: { tenantId: a.tenantId } })).toBe(0);
  });

  it('oferta de OUTRO tenant → rejeitada (anti-IDOR no snapshot)', async () => {
    const a = await makeTenant('BUSINESS');
    const b = await makeTenant('BUSINESS');
    const contactA = await makeContact(a.tenantId, 4);
    const offerB = await makeSiteOffer(b.tenantId, 3);

    await expect(
      scheduleWhatsAppCampaign(
        a.tenantId,
        a.userId,
        { contactIds: [contactA.id], offerId: offerB.id, content: 'x', ...scheduleIn(NOW, 60) },
        NOW,
      ),
    ).rejects.toThrow(/Oferta não encontrada/);
  });

  it('cancelar campanha de OUTRO tenant → false; relatório → null', async () => {
    const a = await makeTenant('BUSINESS');
    const b = await makeTenant('BUSINESS');
    const contactB = await makeContact(b.tenantId, 5);
    const offerB = await makeSiteOffer(b.tenantId, 4);
    const scheduled = await scheduleOk(b.tenantId, b.userId, {
      contactIds: [contactB.id],
      offerId: offerB.id,
      content: 'x',
      ...scheduleIn(NOW, 60),
    });

    const cancel = await cancelWhatsAppCampaign(a.tenantId, a.userId, scheduled.campaignId);
    expect(cancel).toMatchObject({ ok: false });
    expect(await getCampaignReport(a.tenantId, scheduled.campaignId)).toBeNull();

    // O dono continua cancelando a própria (e o relatório dele funciona).
    const ownCancel = await cancelWhatsAppCampaign(b.tenantId, b.userId, scheduled.campaignId);
    expect(ownCancel.ok).toBe(true);
    expect(await getCampaignReport(b.tenantId, scheduled.campaignId)).not.toBeNull();
  });
});

describe('campaigns-server: auditoria sem PII', () => {
  it('metadata do audit tem SÓ contagens/ids — nunca telefone, URL ou conteúdo', async () => {
    const a = await makeTenant('BUSINESS');
    const contact = await makeContact(a.tenantId, 6);
    const offer = await makeSiteOffer(a.tenantId, 5);

    const result = await scheduleOk(a.tenantId, a.userId, {
      contactIds: [contact.id],
      offerId: offer.id,
      content: 'Conteúdo privado da campanha',
      ...scheduleIn(NOW, 60),
    });

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        action: 'campaign.schedule',
        metadata: { path: ['campaignId'], equals: result.campaignId },
      },
    });
    const metadata = audit.metadata as Record<string, unknown>;
    expect(Object.keys(metadata).sort()).toEqual(
      ['campaignId', 'channel', 'optedOutCount', 'recipientCount', 'template'].sort(),
    );
    const raw = JSON.stringify(metadata);
    expect(raw).not.toContain(contact.phone as string);
    expect(raw).not.toContain('loja-');
    expect(raw).not.toContain('Conteúdo privado');
  });
});

describe('campaigns-server: rate limit e cota', () => {
  it('6 agendamentos na mesma hora → o 6º lança FixedWindowRateLimitError', async () => {
    const a = await makeTenant('BUSINESS');
    const contact = await makeContact(a.tenantId, 7);
    const offer = await makeSiteOffer(a.tenantId, 6);

    for (let attempt = 0; attempt < 5; attempt++) {
      await scheduleOk(a.tenantId, a.userId, {
        contactIds: [contact.id],
        offerId: offer.id,
        content: `Campanha ${attempt}`,
        ...scheduleIn(NOW, 60 + attempt),
      });
    }
    await expect(
      scheduleWhatsAppCampaign(
        a.tenantId,
        a.userId,
        { contactIds: [contact.id], offerId: offer.id, content: '6ª', ...scheduleIn(NOW, 90) },
        NOW,
      ),
    ).rejects.toThrow(FixedWindowRateLimitError);
  });

  it('cota mensal unificada: STARTER (1/mês) com campanha existente → bloqueia', async () => {
    const a = await makeTenant('STARTER');
    const contact = await makeContact(a.tenantId, 8);
    const offer = await makeSiteOffer(a.tenantId, 7);

    // Uma campanha WhatsApp já criada neste mês (reserva de cota).
    await prisma.campaign.create({
      data: { tenantId: a.tenantId, channel: 'WHATSAPP', status: 'SENT', content: 'antiga' },
    });

    await expect(
      scheduleWhatsAppCampaign(
        a.tenantId,
        a.userId,
        { contactIds: [contact.id], offerId: offer.id, content: 'x', ...scheduleIn(NOW, 60) },
        NOW,
      ),
    ).rejects.toThrow(CampaignMonthlyLimitError);
  });
});

describe('campaigns-server: janela de agendamento (Brasília)', () => {
  it('passado (ou menos de 5 min à frente) → erro; mais de 30 dias → erro', async () => {
    const a = await makeTenant('BUSINESS');

    const past = scheduleIn(NOW, -10);
    await expect(
      scheduleWhatsAppCampaign(
        a.tenantId,
        a.userId,
        { contactIds: [], offerId: '00000000-0000-0000-0000-000000000000', content: 'x', ...past },
        NOW,
      ),
    ).rejects.toThrow(/pelo menos 5 minutos/);

    const far = {
      scheduleDate: addDaysToDate(getBrazilDateParts(NOW).date, 31),
      scheduleTime: '09:00',
    };
    await expect(
      scheduleWhatsAppCampaign(
        a.tenantId,
        a.userId,
        { contactIds: [], offerId: '00000000-0000-0000-0000-000000000000', content: 'x', ...far },
        NOW,
      ),
    ).rejects.toThrow(/no máximo 30 dias/);
  });

  it('sucesso: scheduledAt em UTC = Brasília + 3h e campanha SCHEDULED', async () => {
    const a = await makeTenant('BUSINESS');
    const contact = await makeContact(a.tenantId, 9);
    const offer = await makeSiteOffer(a.tenantId, 8);
    const input = { scheduleDate: '2026-10-01', scheduleTime: '09:00' };

    const result = await scheduleOk(a.tenantId, a.userId, {
      contactIds: [contact.id],
      offerId: offer.id,
      content: 'Bom dia!',
      ...input,
    });

    expect(result.scheduledAt.toISOString()).toBe('2026-10-01T12:00:00.000Z');
    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: result.campaignId } });
    expect(stored.status).toBe('SCHEDULED');
    expect(stored.scheduledAt?.toISOString()).toBe('2026-10-01T12:00:00.000Z');
  });
});

describe('campaigns-server: opt-out no agendamento', () => {
  it('contato em opt-out é filtrado ANTES de criar linhas (optedOutCount)', async () => {
    const a = await makeTenant('BUSINESS');
    const kept = await makeContact(a.tenantId, 10);
    const opted = await makeContact(a.tenantId, 11);
    const offer = await makeSiteOffer(a.tenantId, 9);
    await registerWhatsAppOptOut(a.tenantId, opted.phone as string);

    const result = await scheduleOk(a.tenantId, a.userId, {
      contactIds: [kept.id, opted.id],
      offerId: offer.id,
      content: 'x',
      ...scheduleIn(NOW, 60),
    });

    expect(result).toMatchObject({ recipientCount: 1, optedOutCount: 1 });
    const rows = await prisma.campaignRecipient.findMany({
      where: { campaignId: result.campaignId },
      select: { contactId: true },
    });
    expect(rows.map((row) => row.contactId)).toEqual([kept.id]);
  });

  it('TODOS em opt-out → erro honesto, sem campanha criada', async () => {
    const a = await makeTenant('BUSINESS');
    const opted = await makeContact(a.tenantId, 12);
    const offer = await makeSiteOffer(a.tenantId, 10);
    await registerWhatsAppOptOut(a.tenantId, opted.phone as string);

    await expect(
      scheduleWhatsAppCampaign(
        a.tenantId,
        a.userId,
        { contactIds: [opted.id], offerId: offer.id, content: 'x', ...scheduleIn(NOW, 60) },
        NOW,
      ),
    ).rejects.toThrow(/opt-out/);
    expect(await prisma.campaign.count({ where: { tenantId: a.tenantId } })).toBe(0);
  });
});

describe('campaigns-server: pré-validação de template no agendamento (probe multi-conexão)', () => {
  const AUTH_SECRET = process.env.AUTH_SECRET ?? '';

  async function makeConnection(tenantId: string, suffix: number, wabaId: string) {
    const { encryptSecret } = await import('@/lib/whatsapp/crypto');
    return prisma.whatsAppConnection.create({
      data: {
        tenantId,
        phoneNumberId: `19876543210${suffix}`,
        businessAccountId: wabaId,
        accessTokenEncrypted: encryptSecret(`EAAG-probe-${suffix}`, AUTH_SECRET),
        verifyTokenHash: `probe-${suffix}`,
        status: 'ACTIVE',
        createdAt: new Date(NOW.getTime() - (2 - suffix) * 1000),
      },
    });
  }

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  it('TODAS as conexões com WABA id inválido → erro honesto NO agendamento (nada é criado)', async () => {
    const a = await makeTenant('BUSINESS');
    const contact = await makeContact(a.tenantId, 20);
    const offer = await makeSiteOffer(a.tenantId, 20);
    const conn = await makeConnection(a.tenantId, 1, `99${runId.slice(0, 6)}777`);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { code: 100, message: 'Unsupported get request.' } }, 400),
      ),
    );

    try {
      await expect(
        scheduleWhatsAppCampaign(
          a.tenantId,
          a.userId,
          {
            contactIds: [contact.id],
            offerId: offer.id,
            content: 'x',
            templateName: 'oferta_teste',
            templateLanguage: 'pt_BR',
            ...scheduleIn(NOW, 60),
          },
          NOW,
        ),
      ).rejects.toThrow(/Reconecte o número/);
      expect(await prisma.campaign.count({ where: { tenantId: a.tenantId } })).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
    await prisma.whatsAppConnection.deleteMany({ where: { id: conn.id } });
  });

  it('uma conexão quebrada + outra com template válido → agenda normalmente', async () => {
    const a = await makeTenant('BUSINESS');
    const contact = await makeContact(a.tenantId, 21);
    const offer = await makeSiteOffer(a.tenantId, 21);
    const broken = await makeConnection(a.tenantId, 1, `98${runId.slice(0, 6)}777`);
    const healthy = await makeConnection(a.tenantId, 2, `97${runId.slice(0, 6)}777`);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(broken.businessAccountId)) {
          return jsonResponse({ error: { code: 100, message: 'does not exist' } }, 400);
        }
        if (url.includes(healthy.businessAccountId)) {
          return jsonResponse({
            data: [
              {
                name: 'oferta_teste',
                status: 'APPROVED',
                category: 'MARKETING',
                language: 'pt_BR',
                components: [
                  { type: 'BODY', text: '🔥 {{1}}', parameters: [{ type: 'text', text: '{{1}}' }] },
                ],
              },
            ],
          });
        }
        return jsonResponse({ error: { message: 'inesperado' } }, 400);
      }),
    );

    try {
      const result = await scheduleOk(a.tenantId, a.userId, {
        contactIds: [contact.id],
        offerId: offer.id,
        content: 'x',
        templateName: 'oferta_teste',
        templateLanguage: 'pt_BR',
        ...scheduleIn(NOW, 60),
      });
      expect(result.recipientCount).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
    await prisma.whatsAppConnection.deleteMany({
      where: { id: { in: [broken.id, healthy.id] } },
    });
  });
});
