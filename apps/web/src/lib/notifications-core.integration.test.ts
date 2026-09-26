/**
 * Notificações do sino (Fase 6): a fonte de eventos de sistema além das
 * conversas — hoje, agendamento feito pela IA (kind APPOINTMENT_BOOKED).
 * Cobre listagem (mais recentes primeiro, com limite), contagem para o
 * badge próprio da Agenda e "abrir o sino = ler tudo" (updateMany
 * condicional: notificação nova durante a leitura permanece não lida).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import {
  getUnreadNotificationCount,
  getUnreadNotifications,
  markAllNotificationsRead,
} from '@/lib/notifications-core';

const runId = randomUUID().slice(0, 8);
let tenantId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `notif-${runId}`, name: 'Notif Tenant', planId: starter.id },
  });
  tenantId = tenant.id;

  await prisma.notification.createMany({
    data: [
      {
        tenantId,
        kind: 'APPOINTMENT_BOOKED',
        title: 'Agendamento confirmado',
        body: 'Ana marcou para sexta-feira, 02/10/2026 às 14:00.',
        link: '/painel/agenda',
        createdAt: new Date('2026-10-01T10:00:00Z'),
      },
      {
        tenantId,
        kind: 'APPOINTMENT_BOOKED',
        title: 'Agendamento confirmado',
        body: 'Bia marcou para sexta-feira, 02/10/2026 às 15:00.',
        link: '/painel/agenda',
        createdAt: new Date('2026-10-01T11:00:00Z'),
      },
      {
        tenantId,
        kind: 'APPOINTMENT_BOOKED',
        title: 'Agendamento confirmado',
        body: 'Caio marcou para sexta-feira, 02/10/2026 às 16:00.',
        link: '/painel/agenda',
        createdAt: new Date('2026-10-01T12:00:00Z'),
      },
      {
        tenantId,
        kind: 'APPOINTMENT_BOOKED',
        title: 'Agendamento confirmado',
        body: 'Duda marcou (já lida).',
        link: '/painel/agenda',
        readAt: new Date('2026-10-01T13:00:00Z'),
        createdAt: new Date('2026-10-01T13:00:00Z'),
      },
    ],
  });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } }); // cascade limpa tudo
  await prisma.$disconnect();
});

describe('notifications-core', () => {
  it('lista só as não lidas, mais recentes primeiro, respeitando o limite', async () => {
    const all = await getUnreadNotifications(tenantId);
    expect(all).toHaveLength(3);
    expect(all.map((n) => n.body)).toEqual([
      'Caio marcou para sexta-feira, 02/10/2026 às 16:00.',
      'Bia marcou para sexta-feira, 02/10/2026 às 15:00.',
      'Ana marcou para sexta-feira, 02/10/2026 às 14:00.',
    ]);
    expect(all[0]?.link).toBe('/painel/agenda');
    expect(all[0]?.kind).toBe('APPOINTMENT_BOOKED');

    const limited = await getUnreadNotifications(tenantId, 2);
    expect(limited).toHaveLength(2);
    expect(limited[0]?.body).toContain('Caio');
  });

  it('contagem alimenta o badge próprio do item Agenda', async () => {
    expect(await getUnreadNotificationCount(tenantId)).toBe(3);
  });

  it('marcar todas como lidas zera; notificação nova depois permanece não lida', async () => {
    expect(await markAllNotificationsRead(tenantId)).toBe(3);
    expect(await getUnreadNotificationCount(tenantId)).toBe(0);
    expect(await getUnreadNotifications(tenantId)).toEqual([]);

    await prisma.notification.create({
      data: {
        tenantId,
        kind: 'APPOINTMENT_BOOKED',
        title: 'Agendamento confirmado',
        body: 'Eva marcou agora.',
        link: '/painel/agenda',
      },
    });
    expect(await getUnreadNotificationCount(tenantId)).toBe(1);

    await markAllNotificationsRead(tenantId); // limpeza para os asserts seguintes
  });
});
