import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E mobile (Frente 5): em viewport 390×844 nenhuma página do site ou do
 * painel pode ter rolagem horizontal (critério do plano:
 * scrollWidth <= innerWidth + 1), e o drawer de navegação abre e navega.
 * O detalhe de lead usa um contato real do seed (nunca dados fictícios
 * novos — spec §40).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

const SITE_PAGES = [
  '/',
  '/entrar',
  '/registrar',
  '/recuperar-senha',
  '/termos',
  '/privacidade',
  '/afiliado',
];

const PAINEL_PAGES = [
  '/painel',
  '/painel/conversas',
  '/painel/agenda',
  '/painel/campanhas',
  '/painel/relatorios',
  '/painel/ia',
  '/painel/integracoes',
  '/painel/configuracoes',
  '/painel/leads',
];

test.use({ viewport: { width: 390, height: 844 } });

// 12 páginas + login: sob carga paralela cada visita custa 1,5–3s — o
// teto padrão de 30s estoura com o teste inteiro verde (sem nenhum passo
// lento). Teto folgado, o objetivo do teste é overflow, não velocidade.
test.setTimeout(120_000);

test.beforeEach(async ({ page }) => {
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

/** Nenhuma rolagem horizontal: o documento não pode ser mais largo que o viewport. */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  // Fontes preguiçosas podem trocar métricas — espera com teto antes de medir.
  await Promise.race([page.evaluate(() => document.fonts.ready), page.waitForTimeout(1000)]);
  // Poll: sob carga paralela o RSC pode hidratar em 2 tempos — a medição
  // tolera uma janela curta até a página assentar.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const doc = document.documentElement;
          return doc.scrollWidth - doc.clientWidth;
        }),
      { message: `rolagem horizontal em ${page.url()}`, timeout: 10_000 },
    )
    .toBeLessThanOrEqual(1);
}

test('páginas do site sem rolagem horizontal em 390px', async ({ page }) => {
  for (const url of SITE_PAGES) {
    await page.goto(url);
    await expectNoHorizontalOverflow(page);
  }
});

test('páginas do painel sem rolagem horizontal em 390px', async ({ page }) => {
  await loginDemo(page);

  for (const url of PAINEL_PAGES) {
    await page.goto(url);
    await expectNoHorizontalOverflow(page);
  }

  // Detalhe de lead: usa o primeiro contato real do seed. goto em vez de
  // click: navegação SPA mantém o SSE de notificações desta página aberto
  // e, sob carga paralela, satura o limite de 6 conexões do Chrome com o
  // dev server — o fetch do RSC fica em fila e o teste estoura o timeout.
  // O goto aborta o SSE da página antes de navegar.
  await page.goto('/painel/leads');
  const leadLink = page.locator('a[href^="/painel/leads/"]').first();
  await expect(leadLink).toBeVisible();
  const href = await leadLink.getAttribute('href');
  expect(href).not.toBeNull();
  await page.goto(href!);
  await expectNoHorizontalOverflow(page);
});

test('drawer mobile abre e navega para Agenda', async ({ page }) => {
  await loginDemo(page);

  const drawer = page.getByRole('dialog', { name: 'Menu de navegação' });
  await expect(drawer).toHaveCount(0);

  await page.getByRole('button', { name: 'Abrir menu de navegação' }).click();
  await expect(drawer).toBeVisible();

  await drawer.getByRole('link', { name: 'Agenda' }).click();
  await page.waitForURL('**/painel/agenda');

  // Navegar pelo menu fecha o drawer.
  await expect(drawer).toHaveCount(0);
});
