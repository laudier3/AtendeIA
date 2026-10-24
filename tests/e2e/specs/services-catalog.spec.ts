import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E do CATÁLOGO CENTRAL DE SERVIÇOS (spec de evolução §1) contra o
 * banco REAL: cadastro completo (tipo/produto/modalidade/preço/duração/
 * requisitos/observações), duplicar SEM vínculos, desativar/reativar sem
 * perder histórico, busca e categoria. Roda no tenant dedicado
 * `agenda-e2e` (mesmo isolamento dos specs de agenda), limpando só os
 * itens do prefixo deste spec.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36).slice(-6);
const DEMO_EMAIL = 'owner@agenda-e2e.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

const serviceName = `E2E Catálogo Consulta ${runId}`;
const productName = `E2E Catálogo Kit ${runId}`;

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
    await prisma.service.deleteMany({
      where: { tenantId: tenant.id, name: { startsWith: 'E2E Catálogo' } },
    });
  }
  await prisma.$disconnect();
});

test('catálogo: cadastro completo, duplicar, desativar/reativar e busca', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto('/painel/agenda/servicos');
  await waitForOverlay(page);

  // Cadastro completo de um SERVIÇO (preço, duração, intervalo, textos).
  await page.getByRole('button', { name: 'Novo serviço' }).click();
  const form = page.locator('form:has(input[name="name"])');
  await form.getByLabel(/Nome/).fill(serviceName);
  await form.getByLabel('Descrição').fill('Avaliação completa com orientações');
  await form.getByLabel('Categoria').fill('Consultas');
  await form.getByLabel('Segmento').fill('Odontologia');
  await form.getByLabel('Tipo *').selectOption('SERVICE');
  await form.getByLabel('Modalidade').selectOption('IN_PERSON');
  await form.getByLabel('Preço (R$)').fill('150');
  await form.getByLabel('Duração (min)').fill('60');
  await form.getByLabel('Intervalo após o atendimento (min)').fill('10');
  await form.getByLabel(/Requisitos/).fill('Trazer exames antigos');
  await form.getByLabel(/Observações internas/).fill('Somente manhãs');
  await form.getByRole('button', { name: 'Cadastrar', exact: true }).click();
  await expect(page.getByText('Item adicionado ao catálogo.')).toBeVisible();

  // Aparece agrupado por categoria (título do grupo) e com o preço
  // formatado no cartão.
  await expect(page.getByRole('heading', { name: 'Consultas' })).toBeVisible();
  const card = page.locator('li', { hasText: serviceName }).first();
  await expect(card.getByText('R$ 150,00')).toBeVisible();
  await expect(card.getByText('1h')).toBeVisible();

  // PRODUTO puro: cadastro sem duração (o e-commerce não tem agenda).
  await form.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Novo serviço' }).click();
  const productForm = page.locator('form:has(input[name="name"])');
  await productForm.getByLabel(/Nome/).fill(productName);
  await productForm.getByLabel('Categoria').fill('Produtos');
  await productForm.getByLabel('Tipo *').selectOption('PRODUCT');
  await productForm.getByLabel('Preço (R$)').fill('49,90');
  await productForm.getByRole('button', { name: 'Cadastrar', exact: true }).click();
  await expect(page.getByText('Item adicionado ao catálogo.')).toBeVisible();
  await expect(page.locator('li', { hasText: productName }).getByText('R$ 49,90')).toBeVisible();

  // Duplicar: cópia com "(cópia)" no nome, sem vínculos de profissional.
  await card.getByRole('button', { name: 'Duplicar' }).click();
  await expect(page.getByText(`${serviceName} (cópia)`)).toBeVisible();

  // Desativar a CÓPIA: some da lista ativa e continua visível com
  // "Mostrar inativos" — histórico preservado (nada é apagado).
  const copyCard = page.locator('li', { hasText: `${serviceName} (cópia)` }).first();
  await copyCard.getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByText(`${serviceName} (cópia)`)).toHaveCount(0);

  await page.getByText('Mostrar inativos').click();
  await expect(page.getByText(`${serviceName} (cópia)`)).toBeVisible();
  await page
    .locator('li', { hasText: `${serviceName} (cópia)` })
    .getByRole('button', { name: 'Ativar' })
    .click();
  await page.getByText('Mostrar inativos').click();
  await expect(page.getByText(`${serviceName} (cópia)`)).toBeVisible();

  // Busca filtra por nome.
  await page.getByLabel('Buscar serviço ou produto').fill(serviceName);
  await expect(page.locator('li', { hasText: serviceName }).first()).toBeVisible();
  await page.getByLabel('Buscar serviço ou produto').fill(productName);
  await expect(page.locator('li', { hasText: serviceName })).toHaveCount(0);
  await expect(page.getByText(productName)).toBeVisible();
  await page.getByLabel('Buscar serviço ou produto').fill('nao-existe-nada');
  await expect(page.getByText('Nenhum item encontrado.')).toBeVisible();
});
