import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E do chat de suporte do SaaS — SÓ a UI (o fluxo de mensagens com a IA
 * é coberto pelo integration com provider mockado; aqui NENHUMA requisição
 * ao LLM é disparada, nem clicamos nos chips, que enviariam a pergunta):
 * a bolha flutuante aparece em todas as páginas do painel (montada no
 * layout) e na HOME pública (visitantes sem login — a rota aceita sessão
 * anônima), abre/fecha (Escape), lista as perguntas frequentes seedadas
 * (tabela SupportFaqItem) e expõe o canal humano (mailto).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria a bolha num context novo.
  await acceptCookieConsent(page);
});

/** Login do usuário demo (seed) e aterrissagem no painel. */
async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

test('bolha abre o chat com a FAQ do banco, fecha com Escape e expõe o e-mail', async ({
  page,
}) => {
  await loginDemo(page);

  const bubble = page.getByRole('button', { name: 'Abrir suporte' });
  await expect(bubble).toBeVisible();

  await bubble.click();
  const dialog = page.getByRole('dialog', { name: 'Suporte smartatende' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Olá! Eu sou o suporte da smartatende.')).toBeVisible();

  // Chips = FAQ seedada (tabela SupportFaqItem). Só conferimos a lista —
  // clicar enviaria a pergunta à IA (fluxo coberto pelo integration).
  await expect(dialog.getByRole('button', { name: 'Como funciona o teste grátis?' })).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Como cancelo minha assinatura?' }),
  ).toBeVisible();

  // Canal humano: mailto para o e-mail de suporte do produto.
  const mailto = dialog.getByRole('link', { name: 'suporte@smartatende.com' });
  await expect(mailto).toBeVisible();
  await expect(mailto).toHaveAttribute('href', 'mailto:suporte@smartatende.com');

  // Escape fecha (padrão dos modais do painel) e a bolha volta.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Abrir suporte' })).toBeVisible();
});

test('a bolha acompanha a navegação do painel (vive no layout, não na rota)', async ({ page }) => {
  await loginDemo(page);

  await expect(page.getByRole('button', { name: 'Abrir suporte' })).toBeVisible();

  await page.getByRole('link', { name: 'Relatórios' }).click();
  await page.waitForURL('**/painel/relatorios');
  await expect(page.getByRole('button', { name: 'Abrir suporte' })).toBeVisible();

  await page.getByRole('link', { name: 'Configurações' }).click();
  await page.waitForURL('**/painel/configuracoes');
  await expect(page.getByRole('button', { name: 'Abrir suporte' })).toBeVisible();
});

test('na home visitantes SEM login também abrem o chat (FAQ via server props)', async ({
  page,
}) => {
  // Home pública — nada de login (a rota aceita sessão anônima).
  await page.goto('/');

  const bubble = page.getByRole('button', { name: 'Abrir suporte' });
  await expect(bubble).toBeVisible();

  await bubble.click();
  const dialog = page.getByRole('dialog', { name: 'Suporte smartatende' });
  await expect(dialog).toBeVisible();

  // Chips = FAQ seedada entregue pelo server na landing. Só conferimos a
  // lista — clicar enviaria a pergunta à IA (fluxo coberto pelo
  // integration, que prova o 200 anônimo + rate limit por IP).
  await expect(dialog.getByRole('button', { name: 'Como funciona o teste grátis?' })).toBeVisible();

  // Canal humano disponível também para visitantes.
  const mailto = dialog.getByRole('link', { name: 'suporte@smartatende.com' });
  await expect(mailto).toBeVisible();
  await expect(mailto).toHaveAttribute('href', 'mailto:suporte@smartatende.com');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Abrir suporte' })).toBeVisible();
});
