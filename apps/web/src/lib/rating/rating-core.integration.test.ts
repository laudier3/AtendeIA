/**
 * Modal de avaliação do painel: banco REAL, sem rede. Cobre o núcleo de
 * dados — cadência (mostra/esconde por `ratingPromptDismissedAt` de 24h e
 * `ratingGivenAt` definitivo), o envio da nota virando um Feedback RATING
 * e a idempotência (avaliar de novo não duplica). As preferências são
 * read-modify-write: o `theme` pré-existente sobrevive.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `server-only` só existe no runtime do Next — neutro em teste (padrão
// dos demais integration tests, ex.: feedback-core).
vi.mock('server-only', () => ({}));

import { prisma } from '@smartatende/database';

import { dismissRatingPrompt, getRatingPromptStatus, submitRating } from '@/lib/rating/rating-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
const userIds: string[] = [];

let tenantId = '';
let freshUserId = '';
let noCommentUserId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const tenant = await prisma.tenant.create({
    data: { slug: `rating-${runId}`, name: 'Rating Tenant', planId: starter.id },
  });
  tenantId = tenant.id;
  tenantIds.push(tenant.id);

  const fresh = await prisma.user.create({
    data: { email: `rating-fresh-${runId}@exemplo.com`, name: 'Avaliadora' },
  });
  freshUserId = fresh.id;
  userIds.push(fresh.id);

  const noComment = await prisma.user.create({
    data: { email: `rating-nocomment-${runId}@exemplo.com`, name: 'Avaliador sem comentário' },
  });
  noCommentUserId = noComment.id;
  userIds.push(noComment.id);

  await prisma.userTenant.createMany({
    data: [
      { userId: fresh.id, tenantId: tenant.id, role: 'OWNER' },
      { userId: noComment.id, tenantId: tenant.id, role: 'ADMIN' },
    ],
  });
});

afterAll(async () => {
  // FKs de Feedback são SetNull — apagar feedback antes de user/tenant.
  await prisma.feedback.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

describe('getRatingPromptStatus: cadência do modal', () => {
  it('usuário sem preferências → mostra', async () => {
    await expect(getRatingPromptStatus(freshUserId)).resolves.toBe('show');
  });

  it('dismiss adia por 24h (data do SERVIDOR)', async () => {
    const before = Date.now();
    await dismissRatingPrompt(freshUserId);
    await expect(getRatingPromptStatus(freshUserId)).resolves.toBe('hidden');

    const user = await prisma.user.findUniqueOrThrow({ where: { id: freshUserId } });
    const dismissedAt = (user.preferences as { ratingPromptDismissedAt?: string } | null)
      ?.ratingPromptDismissedAt;
    expect(dismissedAt).toBeDefined();
    const timestamp = Date.parse(dismissedAt as string);
    expect(Number.isNaN(timestamp)).toBe(false);
    expect(Math.abs(timestamp - before)).toBeLessThan(60_000);
  });

  it('dismiss com mais de 24h → volta a mostrar', async () => {
    await prisma.user.update({
      where: { id: freshUserId },
      data: {
        preferences: {
          ratingPromptDismissedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
        },
      },
    });
    await expect(getRatingPromptStatus(freshUserId)).resolves.toBe('show');
  });
});

describe('submitRating: nota vira Feedback RATING e fecha de vez', () => {
  it('grava o Feedback (categoria/nota/título/descrição) e fecha o modal para sempre', async () => {
    // Preferência pré-existente (tema) precisa SOBREVIVER ao write.
    await prisma.user.update({
      where: { id: freshUserId },
      data: { preferences: { theme: 'light' } },
    });

    const result = await submitRating({
      userId: freshUserId,
      tenantId,
      rating: 4,
      comment: '  Bem rápido e direto.  ',
    });
    expect(result).toBe('ok');
    await expect(getRatingPromptStatus(freshUserId)).resolves.toBe('hidden');

    const feedback = await prisma.feedback.findFirstOrThrow({
      where: { userId: freshUserId, category: 'RATING' },
    });
    expect(feedback).toMatchObject({
      tenantId,
      category: 'RATING',
      title: 'Avaliação do painel — 4/5',
      description: 'Bem rápido e direto.',
      priority: 'MEDIUM',
      satisfaction: 4,
      status: 'RECEIVED',
    });

    const preferences = await prisma.user.findUniqueOrThrow({ where: { id: freshUserId } });
    const stored = preferences.preferences as {
      theme?: string;
      ratingGivenAt?: string;
      ratingPromptDismissedAt?: string;
    } | null;
    expect(stored?.theme).toBe('light'); // read-modify-write preserva
    expect(stored?.ratingGivenAt).toBeDefined();
  });

  it('reavaliar é idempotente: devolve already_rated e não duplica', async () => {
    const result = await submitRating({ userId: freshUserId, tenantId, rating: 5 });
    expect(result).toBe('already_rated');
    const count = await prisma.feedback.count({ where: { userId: freshUserId } });
    expect(count).toBe(1);
  });

  it('sem comentário usa a descrição padrão com a nota', async () => {
    const result = await submitRating({ userId: noCommentUserId, tenantId, rating: 5 });
    expect(result).toBe('ok');
    const feedback = await prisma.feedback.findFirstOrThrow({
      where: { userId: noCommentUserId, category: 'RATING' },
    });
    expect(feedback.description).toBe('Avaliação de 5/5 estrelas enviada pelo painel.');
    expect(feedback.satisfaction).toBe(5);
    await expect(getRatingPromptStatus(noCommentUserId)).resolves.toBe('hidden');
  });
});
