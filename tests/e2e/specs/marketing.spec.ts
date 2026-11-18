import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E do Marketing Autônomo (nov/2026) contra o banco REAL, no tenant
 * dedicado `comercial-e2e` (seed): abas Campanhas/Planejamento/Segmentos,
 * o gate HONESTO do planejador (sem catálogo de serviços o botão responde
 * "dados insuficientes" SEM chamar o LLM — determinístico, sem rede) e os
 * estados vazios reais. O fluxo completo do plano (LLM mockado) é coberto
 * pela suíte de integração — aqui NUNCA se espera rede externa.
 *
 * O spec limpa o próprio resíduo (planos, campanhas planejadas, decisões
 * e rate limits) no início de cada teste.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@comercial-e2e.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

/** O template.tsx cobre a página com um overlay z-[999] a cada navegação
 * (~700ms). Espera ele ficar inerte antes de interagir. */
async function waitForOverlay(page: Page): Promise<void> {
  await expect(page.locator('div.z-\\[999\\]')).toHaveClass(/pointer-events-none/, {
    timeout: 15_000,
  });
}

test.beforeEach(async ({ page }) => {
  await acceptCookieConsent(page);

  // Estado limpo POR TESTE (retry incluso).
  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'comercial-e2e' } });
  if (tenant) {
    await prisma.plannedCampaign.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.campaignPlan.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.audienceSegment.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.aiDecision.deleteMany({ where: { tenantId: tenant.id } });
  }
  await prisma.$disconnect();
});

async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
  await waitForOverlay(page);
}

test('marketing autônomo: abas, planejador honesto sem dados e segmentos vazios', async ({
  page,
}) => {
  await loginDemo(page);

  // ── Navegação renomeada e abas ──
  await page.getByRole('link', { name: 'Marketing Autônomo' }).click();
  await page.waitForURL('**/painel/campanhas');
  await waitForOverlay(page);

  await expect(page.getByRole('heading', { name: 'Marketing Autônomo', level: 2 })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Seções do marketing' })).toBeVisible();

  // ── Planejamento: gate honesto (tenant sem catálogo de serviços) ──
  await page
    .getByRole('navigation', { name: 'Seções do marketing' })
    .getByRole('link', { name: 'Planejamento da IA' })
    .click();
  await page.waitForURL('**/painel/campanhas?aba=planejamento');
  await waitForOverlay(page);

  await page.getByRole('button', { name: 'Planejar com IA' }).click();
  await expect(
    page.getByText(
      'Dados insuficientes para planejar: cadastre serviços ativos no catálogo e tenha contatos com conversas no WhatsApp.',
    ),
  ).toBeVisible();

  await expect(page.getByText('Nenhum plano proposto ainda')).toBeVisible();

  // ── Segmentos: estado vazio real ──
  await page
    .getByRole('navigation', { name: 'Seções do marketing' })
    .getByRole('link', { name: 'Segmentos' })
    .click();
  await page.waitForURL('**/painel/campanhas?aba=segmentos');
  await waitForOverlay(page);

  await expect(page.getByText('Nenhum segmento ainda')).toBeVisible();

  // ── Volta à aba padrão (campanhas manuais seguem intactas) ──
  await page
    .getByRole('navigation', { name: 'Seções do marketing' })
    .getByRole('link', { name: 'Campanhas' })
    .click();
  await page.waitForURL('**/painel/campanhas');
  await waitForOverlay(page);
  await expect(page.getByLabel('Assunto')).toBeVisible();
});
