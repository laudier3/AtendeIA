/**
 * Integração da RETOMADA de campanhas de WhatsApp que falharam
 * (retryWhatsAppCampaign): FAILED → SCHEDULED + destinatários FAILED →
 * PENDING (SENT/OPTED_OUT intactos — nunca reenviar quem recebeu ou pediu
 * saída), estados inválidos recusados com mensagem honesta e isolamento
 * de tenant (anti-IDOR). Postgres e Redis reais.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';
import { getEnv, QUEUES } from '@smartatende/config';

vi.mock('server-only', () => ({}));

import { removeCampaignJob } from '@/lib/whatsapp/campaign-queue';
import { retryWhatsAppCampaign } from '@/lib/whatsapp/campaigns-server';
import { createRedisConnection } from '@/lib/redis';

const queue = new Queue<{ campaignId: string }>(QUEUES.whatsappCampaigns, {
  connection: createRedisConnection(getEnv().REDIS_URL),
});
// Cliente ioredis separado para manipular os ZSETs do BullMQ diretamente
// (o `queue.client` do BullMQ 5 não expõe zrem/zadd).
const redis = createRedisConnection(getEnv().REDIS_URL);

const runId = randomUUID().slice(0, 8);
const NOW = new Date('2026-10-22T15:00:00Z'); // 12:00 BRT

const tenantIds: string[] = [];
const userIds: string[] = [];
const queuedCampaignIds: string[] = [];
let planId = '';
let counter = 0;

async function makeTenant() {
  counter += 1;
  const tenant = await prisma.tenant.create({
    data: { slug: `retry-camp-${counter}-${runId}`, name: 'Retry Tenant', planId },
  });
  tenantIds.push(tenant.id);
  const user = await prisma.user.create({
    data: { name: 'Dono', email: `retry-camp-${counter}-${runId}@exemplo.com` },
  });
  userIds.push(user.id);
  await prisma.userTenant.create({ data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' } });
  return { tenantId: tenant.id, userId: user.id };
}

type RecipientSpec = { status: 'FAILED' | 'SENT' | 'OPTED_OUT' | 'PENDING'; error?: string | null };

/** Campanha WHATSAPP no estado dado + recipients com os estados dados. */
async function makeCampaign(tenantId: string, status: string, specs: RecipientSpec[]) {
  counter += 1;
  const campaign = await prisma.campaign.create({
    data: {
      tenantId,
      channel: 'WHATSAPP',
      status: status as 'FAILED' | 'SENT' | 'CANCELLED' | 'SCHEDULED',
      content: 'Aproveite!',
      scheduledAt: new Date(NOW.getTime() - 60 * 60 * 1000), // já venceu
    },
  });
  for (const [index, spec] of specs.entries()) {
    const contact = await prisma.contact.create({
      data: {
        tenantId,
        name: `Contato ${index}`,
        phone: `55119${String(index).padStart(8, '0')}`,
        type: 'LEAD',
      },
    });
    await prisma.campaignRecipient.create({
      data: {
        campaignId: campaign.id,
        contactId: contact.id,
        phone: contact.phone,
        consentedAt: NOW,
        status: spec.status,
        error: spec.error ?? null,
        ...(spec.status === 'SENT'
          ? { sentAt: NOW, messageId: `wamid_retry_${runId}_${index}` }
          : {}),
      },
    });
  }
  return campaign;
}

async function recipientRows(campaignId: string) {
  return prisma.campaignRecipient.findMany({
    where: { campaignId },
    orderBy: { createdAt: 'asc' },
    select: { status: true, error: true },
  });
}

beforeAll(async () => {
  planId = (await prisma.plan.findUniqueOrThrow({ where: { code: 'BUSINESS' } })).id;
});

afterAll(async () => {
  await Promise.all(queuedCampaignIds.map((id) => removeCampaignJob(id)));
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  redis.disconnect();
});

describe('retryWhatsAppCampaign', () => {
  it('FAILED → SCHEDULED + FAILED → PENDING (SENT e OPTED_OUT intactos)', async () => {
    const { tenantId, userId } = await makeTenant();
    const campaign = await makeCampaign(tenantId, 'FAILED', [
      { status: 'FAILED', error: 'WABA_INVALIDO' },
      { status: 'FAILED', error: 'FALHA_INTERNA' },
      { status: 'SENT' },
      { status: 'OPTED_OUT' },
      { status: 'PENDING' },
    ]);

    const result = await retryWhatsAppCampaign(tenantId, userId, campaign.id);
    expect(result.ok).toBe(true);
    expect(result.message).toContain('2 destinatário(s)');
    queuedCampaignIds.push(campaign.id);

    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(stored.status).toBe('SCHEDULED');

    const rows = await recipientRows(campaign.id);
    expect(rows[0]).toMatchObject({ status: 'PENDING', error: null }); // erro limpo
    expect(rows[1]).toMatchObject({ status: 'PENDING', error: null });
    expect(rows[2]).toMatchObject({ status: 'SENT' }); // nunca reenviar
    expect(rows[3]).toMatchObject({ status: 'OPTED_OUT' }); // nunca reenviar
    expect(rows[4]).toMatchObject({ status: 'PENDING' });

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'campaign.retry', tenantId },
    });
    expect((audit.metadata as Record<string, unknown>).resetRecipients).toBe(2);
  });

  it('campanha SENT → recusada (mensagem honesta)', async () => {
    const { tenantId, userId } = await makeTenant();
    const campaign = await makeCampaign(tenantId, 'SENT', [{ status: 'SENT' }]);

    const result = await retryWhatsAppCampaign(tenantId, userId, campaign.id);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('já foi enviada');
  });

  it('campanha CANCELLED → recusada (mensagem honesta)', async () => {
    const { tenantId, userId } = await makeTenant();
    const campaign = await makeCampaign(tenantId, 'CANCELLED', [{ status: 'PENDING' }]);

    const result = await retryWhatsAppCampaign(tenantId, userId, campaign.id);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('cancelada');
  });

  it('campanha de OUTRO tenant → "não encontrada" (anti-IDOR) e nada muda', async () => {
    const tenantA = await makeTenant();
    const tenantB = await makeTenant();
    const campaign = await makeCampaign(tenantA.tenantId, 'FAILED', [{ status: 'FAILED' }]);

    const result = await retryWhatsAppCampaign(tenantB.tenantId, tenantB.userId, campaign.id);
    expect(result).toEqual({ ok: false, message: 'Campanha não encontrada.' });

    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(stored.status).toBe('FAILED');
  });

  it('campanha inexistente → "não encontrada"', async () => {
    const { tenantId, userId } = await makeTenant();
    const result = await retryWhatsAppCampaign(tenantId, userId, randomUUID());
    expect(result).toEqual({ ok: false, message: 'Campanha não encontrada.' });
  });

  it('retry simultâneo: o segundo perde a corrida (atômico) sem desfazer o primeiro', async () => {
    const { tenantId, userId } = await makeTenant();
    const campaign = await makeCampaign(tenantId, 'FAILED', [{ status: 'FAILED' }]);

    const [first, second] = await Promise.all([
      retryWhatsAppCampaign(tenantId, userId, campaign.id),
      retryWhatsAppCampaign(tenantId, userId, campaign.id),
    ]);
    queuedCampaignIds.push(campaign.id);

    const oks = [first, second].filter((result) => result.ok);
    expect(oks).toHaveLength(1);
    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(stored.status).toBe('SCHEDULED');
  });

  it('job ORIGINAL concluído (mesmo jobId) não engole o re-enfileiramento do retry', async () => {
    const { tenantId, userId } = await makeTenant();
    const campaign = await makeCampaign(tenantId, 'FAILED', [{ status: 'FAILED' }]);

    // Incidente real (22/out/2026): o job da campanha tinha CONCLUÍDO
    // (removeOnComplete mantém os últimos) e o dedupe do BullMQ por
    // jobId devolvia o job antigo em vez de criar outro — o retry
    // "enfileirava" para sempre sem nunca processar.
    await queue.add('send-whatsapp-campaign', { campaignId: campaign.id }, { jobId: campaign.id });
    const oldJob = await queue.getJob(campaign.id);
    expect(oldJob).not.toBeNull();
    // moveToCompleted exige job ativo (lock de worker) — em produção o
    // worker real deixa o job no ZSET `completed` com o hash intacto.
    // Reproduzimos esse estado direto no Redis (nesta versão do BullMQ
    // `wait`/`active` são LISTs e `completed` é ZSET): o dedupe do
    // BullMQ (mesmo jobId) devolvia esse job antigo em vez de criar outro.
    await redis.lrem(queue.toKey('wait'), 1, campaign.id);
    await redis.zadd(queue.toKey('completed'), Date.now(), campaign.id);
    expect(await oldJob!.getState()).toBe('completed');

    const result = await retryWhatsAppCampaign(tenantId, userId, campaign.id);
    expect(result.ok).toBe(true);
    queuedCampaignIds.push(campaign.id);

    // O retry remove o job antigo e cria UM NOVO, de fato na fila.
    const freshJob = await queue.getJob(campaign.id);
    expect(freshJob).not.toBeNull();
    expect(await freshJob!.getState()).toBe('waiting');
  });
});
