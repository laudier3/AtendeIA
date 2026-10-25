import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E da sincronização dos dados da empresa (out/2026): o formulário
 * "Dados da empresa para a IA" (/painel/configuracoes/empresa) e a
 * identidade do modal de configuração são a MESMA fonte — CompanyConfig.
 * 'Sobre a empresa'/'Endereço' do form de informações e 'Descrição da
 * empresa'/'Endereço' da identidade leem e gravam OS MESMOS campos;
 * saudação/apresentação da IA também são editáveis na página. Tudo no
 * banco REAL (demo) — as asserções cruzadas são feitas no Prisma (nunca
 * dado fake). Cada teste restaura o status COMPLETE do demo para o modal
 * de configuração não abrir nas outras specs.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';
const INITIAL_DESCRIPTION = 'Clínica odontológica fictícia do ambiente de desenvolvimento.';

async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

/** fill() do Playwright NÃO seleciona o conteúdo dos textareas deste app
 * (uncontrolled + React 19, Chromium) — sem o select-all o texto entra no
 * cursor (posição 0) e CONCATENA com o valor antigo em vez de substituir.
 * Clicar e Control+A primeiro seleciona tudo; o fill substitui a seleção. */
async function fillTextarea(page: Page, selector: string, value: string): Promise<void> {
  const field = page.locator(selector);
  await field.click();
  await field.press('Control+A');
  await field.fill(value);
}

async function demoConfigRow() {
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'demo' } });
  return prisma.companyConfig.findUniqueOrThrow({ where: { tenantId: demo.id } });
}

async function restoreDemoConfig() {
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'demo' } });
  await prisma.companyConfig.update({
    where: { tenantId: demo.id },
    data: {
      description: INITIAL_DESCRIPTION,
      address: null,
      aiGreeting: null,
      aiPresentation: null,
      humanTransferRules: null,
      status: 'COMPLETE',
      completedAt: new Date(),
    },
  });
  await prisma.$disconnect();
}

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria form/botões num context novo.
  await acceptCookieConsent(page);
});

test.beforeAll(restoreDemoConfig);
test.afterAll(restoreDemoConfig);

test('os dois formulários leem a MESMA fonte (CompanyConfig)', async ({ page }) => {
  await loginDemo(page);
  await page.goto('/painel/configuracoes/empresa');

  // Form de informações ('Sobre a empresa') e identidade ('Descrição da
  // empresa') exibem o MESMO valor — ambos leem CompanyConfig.description.
  await expect(page.locator('textarea[name="about"]')).toHaveValue(INITIAL_DESCRIPTION);
  await expect(page.locator('textarea[name="description"]')).toHaveValue(INITIAL_DESCRIPTION);
  await expect(page.locator('input[name="address"]')).toBeVisible();

  // Card de saudação/apresentação da IA (mesma fonte do passo 2 do modal).
  await expect(page.getByText('Saudação e apresentação da IA')).toBeVisible();
  await expect(page.locator('textarea[name="aiGreeting"]')).toBeVisible();
  await expect(page.locator('textarea[name="aiPresentation"]')).toBeVisible();
  await expect(page.locator('textarea[name="humanTransferRules"]')).toBeVisible();
});

test('form de informações grava Sobre/Endereço na MESMA linha da identidade', async ({ page }) => {
  await loginDemo(page);
  await page.goto('/painel/configuracoes/empresa');

  await fillTextarea(page, 'textarea[name="about"]', 'Sobre salvo pelo e2e de sincronização.');
  await fillTextarea(page, 'textarea[name="address"]', 'Rua E2E, 42 — Centro');
  await page.getByRole('button', { name: 'Salvar dados da empresa' }).click();
  await expect(page.getByText(/Dados salvos/)).toBeVisible();

  // A escrita cai em CompanyConfig — a MESMA linha que o form de
  // identidade grava (sincronização real, não cópia).
  const row = await demoConfigRow();
  expect(row.description).toBe('Sobre salvo pelo e2e de sincronização.');
  expect(row.address).toBe('Rua E2E, 42 — Centro');
  expect(row.status).toBe('INCOMPLETE'); // editar desfaz a revisão

  await restoreDemoConfig();
});

test('form de identidade grava nos MESMOS campos que o form de informações', async ({ page }) => {
  await loginDemo(page);
  await page.goto('/painel/configuracoes/empresa');

  await fillTextarea(
    page,
    'textarea[name="description"]',
    'Descrição salva pela identidade (e2e).',
  );
  await page.locator('input[name="address"]').fill('Av. Identidade, 7');
  await page.getByRole('button', { name: 'Salvar identidade' }).click();
  await expect(page.getByText(/Identidade salva/)).toBeVisible();

  const row = await demoConfigRow();
  expect(row.description).toBe('Descrição salva pela identidade (e2e).');
  expect(row.address).toBe('Av. Identidade, 7');
  expect(row.status).toBe('INCOMPLETE');

  await restoreDemoConfig();
});

test('card de saudação/apresentação grava os extras da IA (fonte do modal)', async ({ page }) => {
  await loginDemo(page);
  await page.goto('/painel/configuracoes/empresa');

  await fillTextarea(page, 'textarea[name="aiGreeting"]', 'Olá! Saudação e2e.');
  await fillTextarea(page, 'textarea[name="aiPresentation"]', 'Apresentação e2e.');
  await page.getByRole('button', { name: 'Salvar saudação e apresentação' }).click();
  await expect(page.getByText(/Saudação e apresentação salvas/)).toBeVisible();

  const row = await demoConfigRow();
  expect(row.aiGreeting).toBe('Olá! Saudação e2e.');
  expect(row.aiPresentation).toBe('Apresentação e2e.');
  expect(row.humanTransferRules).toBeNull();

  await restoreDemoConfig();
});
