import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E do PAINEL DE AVALIAÇÕES (spec de evolução §5) contra o banco REAL:
 * avaliações SEMEADAS via Prisma (notas 5/4/4/1 + um convite PENDING sem
 * resposta) alimentam os KPIs reais (total, média, % positivas, convites
 * sem resposta — nunca nota inventada), a distribuição 1–5, a tabela com
 * busca e o filtro por nota. Roda no tenant dedicado `agenda-e2e`.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@agenda-e2e.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

const CLIENT_NAME = 'E2E Avalia Cliente';

/** O template.tsx cobre a página com um overlay z-[999] a cada navegação. */
async function waitForOverlay(page: Page): Promise<void> {
  await expect(page.locator('div.z-\\[999\\]')).toHaveClass(/pointer-events-none/, {
    timeout: 15_000,
  });
}

async function login(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

test.beforeEach(async ({ page }) => {
  await acceptCookieConsent(page);

  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'agenda-e2e' } });
  if (tenant) {
    await prisma.evaluation.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.evaluationInvite.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.contact.deleteMany({
      where: { tenantId: tenant.id, name: { startsWith: 'E2E Avalia' } },
    });

    const contact = await prisma.contact.create({
      data: { tenantId: tenant.id, name: CLIENT_NAME, phone: '5511988888888', type: 'LEAD' },
    });

    // Notas reais: 5, 4, 4, 1 → média 3.5, 3 positivas (75%).
    const seeds = [
      {
        rating: 5,
        type: 'AI_SERVICE' as const,
        channel: 'WHATSAPP' as const,
        comment: 'Atendimento impecável, muito rápido.',
      },
      { rating: 4, type: 'BOOKING' as const, channel: 'WHATSAPP' as const, comment: null },
      {
        rating: 4,
        type: 'SERVICE' as const,
        channel: 'PANEL' as const,
        comment: 'Gostei bastante do serviço.',
      },
      {
        rating: 1,
        type: 'SERVICE' as const,
        channel: 'WHATSAPP' as const,
        comment: 'Demorou muito para ser atendido.',
      },
    ];
    for (const [index, seed] of seeds.entries()) {
      await prisma.evaluation.create({
        data: {
          tenantId: tenant.id,
          dedupeKey: `e2e-avaliacoes:${index}`,
          type: seed.type,
          channel: seed.channel,
          rating: seed.rating,
          contactId: contact.id,
          comment: seed.comment,
        },
      });
    }

    // Convite PENDENTE sem resposta: entra no KPI, NUNCA vira nota.
    await prisma.evaluationInvite.create({
      data: {
        tenantId: tenant.id,
        dedupeKey: 'e2e-avaliacoes:unanswered',
        type: 'BOOKING',
        channel: 'WHATSAPP',
        contactId: contact.id,
      },
    });
  }
  await prisma.$disconnect();
});

test('KPIs reais, distribuição, tabela, busca e filtro por nota', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto('/painel/avaliacoes');
  await waitForOverlay(page);

  // KPIs calculados das notas semeadas (nada de dado fictício).
  const indicators = page.locator('section[aria-label="Indicadores"]');
  await expect(indicators.getByText('Total de avaliações')).toBeVisible();
  await expect(
    indicators.locator('div', { hasText: 'Total de avaliações' }).getByText('4', { exact: true }),
  ).toBeVisible();
  await expect(
    indicators.locator('div', { hasText: 'Nota média' }).getByText('3.5', { exact: true }),
  ).toBeVisible();
  await expect(
    indicators
      .locator('div', { hasText: 'Avaliações positivas' })
      .getByText('75%', { exact: true }),
  ).toBeVisible();
  await expect(
    indicators.locator('div', { hasText: 'Convites sem resposta' }).getByText('1', { exact: true }),
  ).toBeVisible();

  // Distribuição 1–5 com rótulos acessíveis (figura com aria-label).
  const distribution = page.getByRole('img', { name: /Distribuição das notas/ });
  await expect(distribution).toHaveAttribute('aria-label', /5 — excelente: 1/);
  await expect(distribution).toHaveAttribute('aria-label', /4 — bom: 2/);
  await expect(distribution).toHaveAttribute('aria-label', /1 — péssimo: 1/);

  // Tabela: cliente + comentários reais; total do período.
  await expect(page.getByText('4 no total')).toBeVisible();
  const table = page.locator('table');
  await expect(table.getByText(CLIENT_NAME).first()).toBeVisible();
  await expect(table.getByText('Atendimento impecável, muito rápido.')).toBeVisible();
  await expect(table.getByText('Demorou muito para ser atendido.')).toBeVisible();

  // Filtro por nota (form GET com botão Filtrar): só a avaliação 1 fica.
  await page.locator('select[name="rating"]').selectOption('1');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await page.waitForURL(/rating=1/);
  await waitForOverlay(page);
  await expect(page.getByText('1 no total')).toBeVisible();
  await expect(page.getByText('Demorou muito para ser atendido.')).toBeVisible();
  await expect(page.getByText('Atendimento impecável, muito rápido.')).toHaveCount(0);

  // Busca por comentário: navega para o registro correspondente.
  await page.locator('select[name="rating"]').selectOption('');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await page.waitForURL((url) => !url.searchParams.has('rating'));
  await waitForOverlay(page);
  await page.getByPlaceholder('Comentário ou cliente…').fill('impecável');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await page.waitForURL(/search=impec/);
  await waitForOverlay(page);
  await expect(page.getByText('Atendimento impecável, muito rápido.')).toBeVisible();
  await expect(page.getByText('Demorou muito para ser atendido.')).toHaveCount(0);
});
