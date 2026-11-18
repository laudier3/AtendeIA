import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E da Autonomia da IA + Central de Inteligência (Fase 5/6) contra o
 * banco REAL, no tenant dedicado `comercial-e2e` (seed): salvar nível/
 * limites, kill switch com banner honesto, Central com contagens reais e
 * feed vazio (o worker não roda no servidor e2e — nada executa sozinho).
 * Sem rede externa: nenhuma chamada de LLM acontece nestes fluxos.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@comercial-e2e.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

async function waitForOverlay(page: Page): Promise<void> {
  await expect(page.locator('div.z-\\[999\\]')).toHaveClass(/pointer-events-none/, {
    timeout: 15_000,
  });
}

test.beforeEach(async ({ page }) => {
  await acceptCookieConsent(page);
  // Autonomia volta ao default (ASSISTED, desabilitada) por teste.
  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'comercial-e2e' } });
  if (tenant) {
    await prisma.autonomySettings.deleteMany({ where: { tenantId: tenant.id } });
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

test('autonomia: salvar nível, habilitar e interromper tudo', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('link', { name: 'Autonomia' }).click();
  await page.waitForURL('**/painel/autonomia');
  await waitForOverlay(page);

  await expect(page.getByRole('heading', { name: 'Autonomia da IA' })).toBeVisible();
  // Default honesto: Assistido + desabilitada.
  await expect(
    page.getByText('A IA analisa e recomenda. Você aprova cada campanha e cada acompanhamento.'),
  ).toBeVisible();

  // Sobe para Semiautomático, habilita e salva.
  await page.getByText('Semiautomático', { exact: true }).click();
  await page.getByLabel(/Autonomia habilitada/).check();
  await page.getByRole('button', { name: 'Salvar configuração' }).click();
  await expect(page.getByText('Configuração de autonomia salva.')).toBeVisible();
  await waitForOverlay(page);

  // Kill switch: interrompe tudo na hora e mostra o banner.
  await page.getByPlaceholder('Motivo (opcional)').fill('teste e2e');
  await page.getByRole('button', { name: 'Interromper tudo agora' }).click();
  await expect(page.getByText('Todas as automações foram interrompidas.')).toBeVisible();
  await waitForOverlay(page);
  await expect(page.getByText(/Todas as automações estão INTERROMPIDAS/)).toBeVisible();
});

test('central de inteligência: contagens reais e feed vazio honesto', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('link', { name: 'Central de Inteligência' }).click();
  await page.waitForURL('**/painel/inteligencia');
  await waitForOverlay(page);

  await expect(page.getByRole('heading', { name: 'Central de Inteligência' })).toBeVisible();
  await expect(page.getByText('Decisões da IA (7 dias)')).toBeVisible();
  await expect(page.getByText('Aguardando sua aprovação')).toBeVisible();
  await expect(page.getByText('A IA ainda não registrou decisões')).toBeVisible();
});
