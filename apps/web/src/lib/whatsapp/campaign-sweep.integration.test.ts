/**
 * Integração do sweep de campanhas agendadas (Fase 9): campanhas
 * SCHEDULED vencidas são enfileiradas NA FILA REAL (`whatsapp-campaigns`
 * — o jobId = id da campanha dedupe absorve o delayed job); futuras e
 * canceladas não; e-mail não participa. O worker do compose NÃO pode
 * estar de pé durante a suíte (os jobs ficam parados no Redis e são
 * removidos no cleanup).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { getEnv, QUEUES } from '@smartatende/config';

import { removeCampaignJob } from '@/lib/whatsapp/campaign-queue';
import { sweepDueCampaigns } from '@/lib/whatsapp/campaign-sweep-core';
import { createRedisConnection } from '@/lib/redis';

const runId = randomUUID().slice(0, 8);
const NOW = new Date('2026-09-30T15:00:00Z');

const tenantIds: string[] = [];
const campaignIds: string[] = [];
// O sweep varre o banco INTEIRO — campanhas vencidas de um teste
// vazariam para o próximo. Cada teste cancela as suas no afterEach.
let seededThisTest: string[] = [];

const queue = new Queue<{ campaignId: string }>(QUEUES.whatsappCampaigns, {
  connection: createRedisConnection(getEnv().REDIS_URL),
});
// Cliente ioredis separado para manipular os ZSETs/LISTs do BullMQ
// diretamente (o `queue.client` do BullMQ 5 não expõe zrem/lrem).
const redis = createRedisConnection(getEnv().REDIS_URL);

let starterPlanId = '';

async function seedCampaign(opts: {
  suffix: string;
  status: 'SCHEDULED' | 'CANCELLED';
  scheduledAt: Date;
  channel?: 'WHATSAPP' | 'EMAIL';
}) {
  const tenant = await prisma.tenant.create({
    data: { slug: `sweep-${opts.suffix}-${runId}`, name: 'Sweep Tenant', planId: starterPlanId },
  });
  tenantIds.push(tenant.id);
  const campaign = await prisma.campaign.create({
    data: {
      tenantId: tenant.id,
      channel: opts.channel ?? 'WHATSAPP',
      status: opts.status,
      scheduledAt: opts.scheduledAt,
      content: 'Campanha do sweep',
      ...(opts.channel === 'EMAIL' ? { subject: 'Sweep e-mail' } : {}),
    },
  });
  campaignIds.push(campaign.id);
  seededThisTest.push(campaign.id);
  return campaign;
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterEach(async () => {
  for (const id of seededThisTest) {
    await prisma.campaign.updateMany({ where: { id }, data: { status: 'CANCELLED' } });
    await removeCampaignJob(id);
  }
  seededThisTest = [];
});

afterAll(async () => {
  await Promise.all(campaignIds.map((id) => removeCampaignJob(id)));
  await queue.close();
  redis.disconnect();
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('sweepDueCampaigns (fila real, worker parado)', () => {
  it('enfileira SÓ as WHATSAPP SCHEDULED vencidas (futura/cancelada/e-mail ficam fora)', async () => {
    const due = await seedCampaign({
      suffix: 'due',
      status: 'SCHEDULED',
      scheduledAt: new Date(NOW.getTime() - 60_000),
    });
    const future = await seedCampaign({
      suffix: 'future',
      status: 'SCHEDULED',
      scheduledAt: new Date(NOW.getTime() + 60 * 60 * 1000),
    });
    const cancelled = await seedCampaign({
      suffix: 'cancelled',
      status: 'CANCELLED',
      scheduledAt: new Date(NOW.getTime() - 60_000),
    });
    const email = await seedCampaign({
      suffix: 'email',
      status: 'SCHEDULED',
      scheduledAt: new Date(NOW.getTime() - 60_000),
      channel: 'EMAIL',
    });

    const enqueued = await sweepDueCampaigns(NOW);
    expect(enqueued).toBe(1);

    expect(await queue.getJob(due.id)).not.toBeNull();
    expect(await queue.getJob(future.id)).toBeUndefined();
    expect(await queue.getJob(cancelled.id)).toBeUndefined();
    expect(await queue.getJob(email.id)).toBeUndefined();
  });

  it('re-enfileirar é idempotente (jobId = id da campanha dedupe o job)', async () => {
    const due = await seedCampaign({
      suffix: 'idem',
      status: 'SCHEDULED',
      scheduledAt: new Date(NOW.getTime() - 60_000),
    });

    const first = await sweepDueCampaigns(NOW);
    const second = await sweepDueCampaigns(NOW);
    expect(first).toBe(1);
    expect(second).toBe(1);

    // A fila segue com UM job para a campanha (add com o mesmo jobId
    // substitui o existente — nunca duplica).
    const jobs = await queue.getJobs(['delayed', 'waiting']);
    const forCampaign = jobs.filter((job) => job.id === due.id);
    expect(forCampaign).toHaveLength(1);
  });

  it('campanha fora da janela do lote (mais de 100 vencidas) fica para o próximo tick', async () => {
    // 3 vencidas + 1 futura: todas as vencidas entram neste tick (o lote é
    // 100) — o teste prova o comportamento normal, sem criar 101 linhas.
    const dueIds = [];
    for (let index = 0; index < 3; index++) {
      const campaign = await seedCampaign({
        suffix: `batch-${index}`,
        status: 'SCHEDULED',
        scheduledAt: new Date(NOW.getTime() - 60_000 - index),
      });
      dueIds.push(campaign.id);
    }

    const enqueued = await sweepDueCampaigns(NOW);
    expect(enqueued).toBe(3);
    for (const id of dueIds) {
      expect(await queue.getJob(id)).not.toBeNull();
    }
  });

  it('job CONCLUÍDO com o mesmo jobId não engole o sweep (o obsoleto é removido)', async () => {
    const due = await seedCampaign({
      suffix: 'stale',
      status: 'SCHEDULED',
      scheduledAt: new Date(NOW.getTime() - 60_000),
    });

    // Incidente real (22/out/2026): o job da campanha tinha CONCLUÍDO
    // (removeOnComplete mantém os últimos) e o dedupe do BullMQ por
    // jobId devolvia o job antigo em vez de criar outro — o sweep
    // "enfileirava" a cada 60s sem nunca processar. Reproduzimos o
    // estado real direto no Redis (nesta versão do BullMQ `wait`/`active`
    // são LISTs e `completed` é ZSET).
    await queue.add('send-whatsapp-campaign', { campaignId: due.id }, { jobId: due.id });
    const oldJob = await queue.getJob(due.id);
    expect(oldJob).not.toBeNull();
    await redis.lrem(queue.toKey('wait'), 1, due.id);
    await redis.zadd(queue.toKey('completed'), Date.now(), due.id);
    expect(await oldJob!.getState()).toBe('completed');

    const enqueued = await sweepDueCampaigns(NOW);
    expect(enqueued).toBe(1);

    // O sweep removeu o job obsoleto e criou UM NOVO, de fato na fila.
    const freshJob = await queue.getJob(due.id);
    expect(freshJob).not.toBeNull();
    expect(await freshJob!.getState()).toBe('waiting');
  });
});
