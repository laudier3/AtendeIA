import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test, type Page } from '@playwright/test';
import type { Prisma } from '@smartatende/database';

import { seedCookieConsentOnly } from '../helpers/consent';

/**
 * E2E do modal de avaliação do painel (out/2026) contra o banco REAL:
 * 1. usuário demo (nunca avaliou) vê o modal e "Agora não" adia por 24h —
 *    recarregar NÃO mostra de novo (estado no servidor);
 * 2. com o adiamento expirado (25h, simulado via prisma), o modal volta;
 *    avaliar com 4 estrelas fecha para sempre (recarregar não mostra) e
 *    grava um Feedback RATING com a nota.
 *
 * Supressão de outros specs: acceptCookieConsent grava
 * `smartatende.rating.suppress` — AQUI usamos seedCookieConsentOnly + só o
 * tour concluído, para o modal real aparecer. O contador de rate limit do
 * POST (5/hora por usuário) é zerado no início; as preferências do demo
 * são limpas no início E no fim (a demo nasce "nunca avaliou" por execução).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@demo.smartatende.local';
const PASSWORD = 'Demo1234';

async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

/** Consentimento LGPD + tour concluído, mas SEM suprimir o modal de
 * avaliação — é ele o alvo deste spec. */
async function seedDemoContext(page: Page): Promise<void> {
  await seedCookieConsentOnly(page);
  await page.addInitScript(() => {
    localStorage.setItem('smartatende.tour.done', '1');
  });
}

/** Remove as chaves de rating das preferências do demo (preserva o resto,
 * ex.: tema) — a suíte é repetível e a demo fica limpa. */
async function resetDemoRatingPreferences(): Promise<void> {
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
  if (demo) {
    const preferences = (demo.preferences as Record<string, unknown> | null) ?? {};
    if ('ratingPromptDismissedAt' in preferences || 'ratingGivenAt' in preferences) {
      const { ratingPromptDismissedAt: _dismissed, ratingGivenAt: _given, ...rest } = preferences;
      await prisma.user.update({
        where: { id: demo.id },
        data: { preferences: rest as Prisma.InputJsonValue },
      });
    }
  }
  await prisma.$disconnect();
}

test.beforeEach(async ({ page }) => {
  await seedDemoContext(page);
});

test.beforeAll(async () => {
  const url = process.env.REDIS_URL;
  if (url) {
    const redis = new Redis(url, { maxRetriesPerRequest: 1 });
    const keys = await redis.keys('rating:*');
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  }
  await resetDemoRatingPreferences();
});

test.afterAll(async () => {
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
  if (demo) {
    // Só as linhas que ESTE spec cria (avaliações do demo).
    await prisma.feedback.deleteMany({
      where: { userId: demo.id, category: 'RATING' },
    });
  }
  await prisma.$disconnect();
  await resetDemoRatingPreferences();
});

test('modal aparece uma vez e "Agora não" adia por 24h (recarregar não mostra)', async ({
  page,
}) => {
  await loginDemo(page);

  const dialog = page.getByRole('dialog', { name: 'Como está sendo sua experiência?' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });

  // Adiar: o POST precisa COMPLETAR antes do reload (estado no servidor).
  const dismissResponse = page.waitForResponse(
    (response) => response.url().includes('/api/rating') && response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Agora não' }).click();
  await dismissResponse;
  await expect(dialog).toBeHidden();

  // Recarregar no mesmo dia: o servidor decide 'hidden' — o modal nem monta.
  await page.reload();
  await expect(page.getByLabel('Buscar conversas')).toBeVisible();
  await expect(dialog).toBeHidden();
});

test('com o adiamento expirado o modal volta e avaliar fecha para sempre', async ({ page }) => {
  // Adiamento de 25h atrás: fora da janela de 24h → mostra de novo.
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_EMAIL } });
  const preferences = (demo.preferences as Record<string, unknown> | null) ?? {};
  await prisma.user.update({
    where: { id: demo.id },
    data: {
      preferences: {
        ...preferences,
        ratingPromptDismissedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      },
    },
  });
  await prisma.$disconnect();

  await loginDemo(page);

  const dialog = page.getByRole('dialog', { name: 'Como está sendo sua experiência?' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });

  await dialog.getByRole('radio', { name: '4 estrelas' }).click();
  await dialog.getByLabel('Conte mais').fill('Painel rápido e claro de usar no dia a dia.');
  await dialog.getByRole('button', { name: 'Enviar avaliação' }).click();

  // O título do diálogo vira o do agradecimento — o nome acessível muda.
  const thanks = page.getByRole('dialog', { name: 'Obrigado pela avaliação!' });
  await expect(thanks).toBeVisible();
  await thanks.getByRole('button', { name: 'Fechar' }).click();
  await expect(thanks).toBeHidden();

  // Recarregar: avaliou → 'hidden' para sempre (ratingGivenAt).
  await page.reload();
  await expect(page.getByLabel('Buscar conversas')).toBeVisible();
  await expect(dialog).toBeHidden();

  // E a nota virou um Feedback RATING no banco (visível na triagem admin).
  const prismaCheck = await import('@smartatende/database');
  const feedback = await prismaCheck.prisma.feedback.findFirst({
    where: { userId: demo.id, category: 'RATING' },
  });
  expect(feedback).toMatchObject({
    title: 'Avaliação do painel — 4/5',
    description: 'Painel rápido e claro de usar no dia a dia.',
    satisfaction: 4,
    priority: 'MEDIUM',
    status: 'RECEIVED',
  });
  await prismaCheck.prisma.$disconnect();
});
