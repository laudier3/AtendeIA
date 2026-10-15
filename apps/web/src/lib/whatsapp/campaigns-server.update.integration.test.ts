/**
 * Integração da EDIÇÃO de campanhas de WhatsApp (updateWhatsAppCampaign):
 * troca/remoção do link (snapshot novo), re-agendamento com revalidação da
 * janela (+5min..+30d), só SCHEDULED, isolamento de tenant (anti-IDOR) e
 * audit. Postgres e Redis reais; sem template (evita rede da Meta — a
 * pré-validação de template já é coberta pela suíte security).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

vi.mock('server-only', () => ({}));

import { getBrazilDateParts, minutesToTimeLabel } from '@/lib/agenda/scheduling-core';
import { removeCampaignJob } from '@/lib/whatsapp/campaign-queue';
import {
  CampaignScheduleError,
  scheduleWhatsAppCampaign,
  updateWhatsAppCampaign,
} from '@/lib/whatsapp/campaigns-server';

const runId = randomUUID().slice(0, 8);
const NOW = new Date('2026-10-15T15:00:00Z'); // 12:00 BRT

const tenantIds: string[] = [];
const userIds: string[] = [];
const queuedCampaignIds: string[] = [];
let planId = '';
let counter = 0;

async function makeTenant() {
  counter += 1;
  const tenant = await prisma.tenant.create({
    data: { slug: `upd-camp-${counter}-${runId}`, name: 'Update Tenant', planId },
  });
  tenantIds.push(tenant.id);
  const user = await prisma.user.create({
    data: { name: 'Dono', email: `upd-camp-${counter}-${runId}@exemplo.com` },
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

async function makeSiteOffer(tenantId: string, suffix: number, name = 'Produto') {
  const site = await prisma.site.create({
    data: {
      tenantId,
      url: `https://upd-loja-${suffix}-${runId}.example.com`,
      kind: 'ECOMMERCE',
      title: 'Loja',
    },
  });
  return prisma.siteOffer.create({
    data: { siteId: site.id, kind: 'PRODUCT', name, url: `${site.url}/p/1`, isChosen: true },
  });
}

/** Data/hora de Brasília `aheadMinutes` à frente de `now`. */
function scheduleIn(now: Date, aheadMinutes: number) {
  const target = new Date(now.getTime() + aheadMinutes * 60_000);
  const parts = getBrazilDateParts(target);
  return { scheduleDate: parts.date, scheduleTime: minutesToTimeLabel(parts.minutes) };
}

beforeAll(async () => {
  planId = (await prisma.plan.findUniqueOrThrow({ where: { code: 'BUSINESS' } })).id;
});

afterAll(async () => {
  await Promise.all(queuedCampaignIds.map((id) => removeCampaignJob(id)));
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('agendamento com/sem link (snapshot)', () => {
  it('offerId null → campanha sem link (todos os campos de oferta nulos)', async () => {
    const { tenantId, userId } = await makeTenant();
    const contact = await makeContact(tenantId, 1);

    const result = await scheduleWhatsAppCampaign(
      tenantId,
      userId,
      { contactIds: [contact.id], offerId: null, content: 'Só o texto!', ...scheduleIn(NOW, 60) },
      NOW,
    );
    queuedCampaignIds.push(result.campaignId);

    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: result.campaignId } });
    expect(stored).toMatchObject({
      offerId: null,
      offerKind: null,
      offerTitle: null,
      offerImageUrl: null,
      offerPriceLabel: null,
      offerUrl: null,
    });
    expect(stored.content).toBe('Só o texto!');
  });

  it('sem link e texto em branco → erro honesto (nada envia vazio)', async () => {
    const { tenantId, userId } = await makeTenant();
    const contact = await makeContact(tenantId, 2);

    await expect(
      scheduleWhatsAppCampaign(
        tenantId,
        userId,
        { contactIds: [contact.id], offerId: null, content: '   ', ...scheduleIn(NOW, 60) },
        NOW,
      ),
    ).rejects.toThrow(/texto da mensagem/);
    expect(await prisma.campaign.count({ where: { tenantId } })).toBe(0);
  });
});

describe('updateWhatsAppCampaign', () => {
  it('troca o link e o horário; snapshot novo + audit campaign.update', async () => {
    const { tenantId, userId } = await makeTenant();
    const contact = await makeContact(tenantId, 3);
    const offerA = await makeSiteOffer(tenantId, 1, 'Produto A');
    const offerB = await makeSiteOffer(tenantId, 2, 'Produto B');

    const scheduled = await scheduleWhatsAppCampaign(
      tenantId,
      userId,
      { contactIds: [contact.id], offerId: offerA.id, content: 'v1', ...scheduleIn(NOW, 60) },
      NOW,
    );
    queuedCampaignIds.push(scheduled.campaignId);

    const updated = await updateWhatsAppCampaign(
      tenantId,
      userId,
      scheduled.campaignId,
      { offerId: offerB.id, content: 'v2', ...scheduleIn(NOW, 90) },
      NOW,
    );
    expect(updated.scheduledAt.getTime() - NOW.getTime()).toBe(90 * 60_000);

    const stored = await prisma.campaign.findUniqueOrThrow({
      where: { id: scheduled.campaignId },
    });
    expect(stored).toMatchObject({ content: 'v2', offerTitle: 'Produto B', status: 'SCHEDULED' });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'campaign.update', tenantId },
    });
    expect((audit.metadata as Record<string, unknown>).campaignId).toBe(scheduled.campaignId);
  });

  it('remove o link (offerId null) → snapshot nulo e texto preservado', async () => {
    const { tenantId, userId } = await makeTenant();
    const contact = await makeContact(tenantId, 4);
    const offer = await makeSiteOffer(tenantId, 3);

    const scheduled = await scheduleWhatsAppCampaign(
      tenantId,
      userId,
      { contactIds: [contact.id], offerId: offer.id, content: 'com link', ...scheduleIn(NOW, 60) },
      NOW,
    );
    queuedCampaignIds.push(scheduled.campaignId);

    await updateWhatsAppCampaign(
      tenantId,
      userId,
      scheduled.campaignId,
      { offerId: null, content: 'agora sem link', ...scheduleIn(NOW, 120) },
      NOW,
    );

    const stored = await prisma.campaign.findUniqueOrThrow({
      where: { id: scheduled.campaignId },
    });
    expect(stored.offerId).toBeNull();
    expect(stored.offerTitle).toBeNull();
    expect(stored.content).toBe('agora sem link');
  });

  it('revalida a janela de horário (passado → erro; nada muda)', async () => {
    const { tenantId, userId } = await makeTenant();
    const contact = await makeContact(tenantId, 5);
    const offer = await makeSiteOffer(tenantId, 4);

    const scheduled = await scheduleWhatsAppCampaign(
      tenantId,
      userId,
      { contactIds: [contact.id], offerId: offer.id, content: 'v1', ...scheduleIn(NOW, 60) },
      NOW,
    );
    queuedCampaignIds.push(scheduled.campaignId);

    await expect(
      updateWhatsAppCampaign(
        tenantId,
        userId,
        scheduled.campaignId,
        { offerId: offer.id, content: 'v2', ...scheduleIn(NOW, -10) },
        NOW,
      ),
    ).rejects.toThrow(/pelo menos 5 minutos/);

    const stored = await prisma.campaign.findUniqueOrThrow({
      where: { id: scheduled.campaignId },
    });
    expect(stored.content).toBe('v1'); // intacta
  });

  it('oferta de OUTRO tenant → rejeitada (anti-IDOR no snapshot novo)', async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const contact = await makeContact(a.tenantId, 6);
    const offerA = await makeSiteOffer(a.tenantId, 5);
    const offerB = await makeSiteOffer(b.tenantId, 6);

    const scheduled = await scheduleWhatsAppCampaign(
      a.tenantId,
      a.userId,
      { contactIds: [contact.id], offerId: offerA.id, content: 'v1', ...scheduleIn(NOW, 60) },
      NOW,
    );
    queuedCampaignIds.push(scheduled.campaignId);

    await expect(
      updateWhatsAppCampaign(
        a.tenantId,
        a.userId,
        scheduled.campaignId,
        { offerId: offerB.id, content: 'v2', ...scheduleIn(NOW, 90) },
        NOW,
      ),
    ).rejects.toThrow(/Oferta não encontrada/);
  });

  it('campanha de OUTRO tenant → não encontrada; só SCHEDULED é editável', async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const contact = await makeContact(b.tenantId, 7);
    const offerB = await makeSiteOffer(b.tenantId, 7);

    const scheduled = await scheduleWhatsAppCampaign(
      b.tenantId,
      b.userId,
      { contactIds: [contact.id], offerId: offerB.id, content: 'x', ...scheduleIn(NOW, 60) },
      NOW,
    );
    queuedCampaignIds.push(scheduled.campaignId);

    // Outro tenant: nem enxerga a campanha.
    await expect(
      updateWhatsAppCampaign(
        a.tenantId,
        a.userId,
        scheduled.campaignId,
        { offerId: null, content: 'invadida', ...scheduleIn(NOW, 90) },
        NOW,
      ),
    ).rejects.toThrow(/não encontrada/);

    // Não-SCHEDULED (CANCELLED aqui) → não editável.
    await prisma.campaign.update({
      where: { id: scheduled.campaignId },
      data: { status: 'CANCELLED' },
    });
    await expect(
      updateWhatsAppCampaign(
        b.tenantId,
        b.userId,
        scheduled.campaignId,
        { offerId: null, content: 'tarde', ...scheduleIn(NOW, 90) },
        NOW,
      ),
    ).rejects.toThrow(/cancelada/);
  });

  it('texto em branco → erro honesto e campanha intacta', async () => {
    const { tenantId, userId } = await makeTenant();
    const contact = await makeContact(tenantId, 8);
    const offer = await makeSiteOffer(tenantId, 8);

    const scheduled = await scheduleWhatsAppCampaign(
      tenantId,
      userId,
      { contactIds: [contact.id], offerId: offer.id, content: 'v1', ...scheduleIn(NOW, 60) },
      NOW,
    );
    queuedCampaignIds.push(scheduled.campaignId);

    await expect(
      updateWhatsAppCampaign(
        tenantId,
        userId,
        scheduled.campaignId,
        { offerId: offer.id, content: '  ', ...scheduleIn(NOW, 90) },
        NOW,
      ),
    ).rejects.toThrow(CampaignScheduleError);
  });

  it('emojis, acentos e quebras de linha sobrevivem ao schedule e à edição (byte a byte)', async () => {
    const { tenantId, userId } = await makeTenant();
    const contact = await makeContact(tenantId, 9);

    const original = 'Olá, cliente! 🎉\nAproveite: até 50% OFF 😍✨\n— Equipe Café ☕';
    const scheduled = await scheduleWhatsAppCampaign(
      tenantId,
      userId,
      { contactIds: [contact.id], offerId: null, content: original, ...scheduleIn(NOW, 60) },
      NOW,
    );
    queuedCampaignIds.push(scheduled.campaignId);

    // O banco guarda o conteúdo EXATAMENTE como o dono digitou.
    const stored = await prisma.campaign.findUniqueOrThrow({
      where: { id: scheduled.campaignId },
    });
    expect(stored.content).toBe(original);

    const edited = 'Reagendado ✅ — novo horário ⏰\nAté logo! 👋';
    await updateWhatsAppCampaign(
      tenantId,
      userId,
      scheduled.campaignId,
      { offerId: null, content: edited, ...scheduleIn(NOW, 90) },
      NOW,
    );
    const updated = await prisma.campaign.findUniqueOrThrow({
      where: { id: scheduled.campaignId },
    });
    expect(updated.content).toBe(edited);
  });
});
