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
  // Planos: a seção vive em /painel#planos (o carrossel mobile é
  // auditado no teste dedicado). /painel/planos é 404 e /painel/planos/
  // cartoes redireciona de volta para #planos quando não há customer
  // Stripe — rota coberta por teste próprio abaixo.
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

/** Auditoria visual elementar (Feature 6): nenhum elemento visível pode
 * sangrar para fora do viewport na horizontal — o documento pode não
 * rolar e ainda assim um card/texto escapar cortado. Carrosséis são a
 * exceção declarada: filhos de container com overflow-x rolável ficam
 * fora da checagem (é a mecânica deles). */
async function expectNoElementBleed(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const vw = window.innerWidth;
          const offenders: string[] = [];
          for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) continue;
            // Decorativos (blobs, glows de fundo) sangram por design e são
            // recortados — só conteúdo visível conta: texto, controles,
            // links, mídia.
            if (
              (el.textContent ?? '').trim() === '' &&
              !el.querySelector('input, select, textarea, button, a, img, video, iframe')
            ) {
              continue;
            }
            let parent = el.parentElement;
            let scrollable = false;
            while (parent && parent !== document.body) {
              const ps = getComputedStyle(parent);
              if (
                /(auto|scroll)/.test(ps.overflowX) &&
                parent.scrollWidth > parent.clientWidth + 1
              ) {
                scrollable = true;
                break;
              }
              parent = parent.parentElement;
            }
            if (scrollable) continue;
            if (rect.right > vw + 1 || rect.left < -1) {
              const tag = el.tagName.toLowerCase();
              const cls = typeof el.className === 'string' ? el.className.split(' ')[0] : 'svg';
              offenders.push(
                `<${tag}${cls ? `.${cls}` : ''}> left=${Math.round(rect.left)} right=${Math.round(rect.right)}`,
              );
            }
          }
          return offenders.slice(0, 5);
        }),
      { message: `elemento sangrando o viewport em ${page.url()}`, timeout: 10_000 },
    )
    .toHaveLength(0);
}

test('páginas do site sem rolagem horizontal em 390px', async ({ page }) => {
  for (const url of SITE_PAGES) {
    await page.goto(url);
    await expectNoHorizontalOverflow(page);
    await expectNoElementBleed(page);
  }
});

test('páginas do painel sem rolagem horizontal em 390px', async ({ page }) => {
  await loginDemo(page);

  for (const url of PAINEL_PAGES) {
    await page.goto(url);
    await expectNoHorizontalOverflow(page);
    await expectNoElementBleed(page);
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

// ── Feature 6 (auditoria mobile/visual): tablet, carrossel e forms ──

test.describe('tablet 768px', () => {
  test.use({ viewport: { width: 768, height: 1024 } });

  test('páginas do painel sem rolagem horizontal em 768px', async ({ page }) => {
    await loginDemo(page);
    for (const url of PAINEL_PAGES) {
      await page.goto(url);
      await expectNoHorizontalOverflow(page);
      await expectNoElementBleed(page);
    }
  });
});

test('cartões sem customer Stripe voltam para os planos (#planos)', async ({ page }) => {
  await loginDemo(page);
  // O seed mantém stripeCustomerId NULL de propósito (nunca houve
  // checkout): o redirect() do servidor vira navegação client-side para
  // /painel#planos — espera a aterrissagem, não o goto.
  await page.goto('/painel/planos/cartoes');
  await page.waitForURL('**/painel#planos');
  await expect(page.getByRole('heading', { name: 'Planos', level: 2 })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test('carrossel de planos no mobile: desliza até o último plano sem vazar o documento', async ({
  page,
}) => {
  await loginDemo(page);
  await page.goto('/painel#planos');
  await expectNoHorizontalOverflow(page);

  const carousel = page.locator('section[aria-label="Planos"] .overflow-x-auto');
  await expect(carousel).toBeVisible();

  // Em 390px há mais card do que tela: o carrossel é deslizável.
  await expect
    .poll(() => carousel.evaluate((el) => el.scrollWidth - el.clientWidth), {
      message: 'carrossel deveria ter conteúdo além da largura em 390px',
      timeout: 10_000,
    })
    .toBeGreaterThan(0);

  // O último plano é alcançável deslizando (scrollIntoView rola o
  // container) e o documento continua sem rolagem horizontal.
  const lastCard = carousel.locator('.snap-start').last();
  await lastCard.scrollIntoViewIfNeeded();
  await expect(lastCard).toBeInViewport();
  await expectNoHorizontalOverflow(page);
});

test('agenda no mobile: cadastro de profissional abre com campos empilhados', async ({ page }) => {
  await loginDemo(page);
  await page.goto('/painel/agenda/profissionais');
  await expectNoHorizontalOverflow(page);

  // Abre o formulário de cadastro (não submete — a demo permanece limpa)
  // e confere que nome/cargo estão visíveis sem quebrar o layout.
  const novo = page.getByRole('button', { name: 'Novo profissional' });
  await expect(novo).toBeVisible();
  await novo.click();
  await expect(page.getByLabel('Nome')).toBeVisible();
  await expect(page.getByLabel('Cargo (opcional)')).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // O formulário de agendamento manual (calendário) também empilha sem
  // overflow: ?novo=1 abre o dialog já no primeiro render.
  await page.goto('/painel/agenda/calendario?novo=1');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Horário' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
