import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { seedCookieConsentOnly } from '../helpers/consent';

/**
 * E2E do tour de onboarding: na primeira visita ao painel o modal abre
 * (localStorage vazio), navega com Próximo/Voltar, fecha com Concluir ou
 * Pular tour — e NUNCA volta depois disso (persistência em localStorage).
 * Aqui o consentimento é semeado SEM a chave do tour (seedCookieConsentOnly)
 * de propósito: o spec valida o fluxo real de primeira visita. O modal de
 * AVALIAÇÃO é suprimido (rating.suppress): ele esperaria o tour terminar
 * e abriria 1,6s depois, quebrando o `toHaveCount(0)` do dialog genérico
 * pós-reload — o fluxo real da avaliação é coberto pelo rating.spec.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

test.beforeEach(async ({ page }) => {
  await seedCookieConsentOnly(page);
  await page.addInitScript(() => {
    localStorage.setItem('smartatende.rating.suppress', '1');
  });
});

async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

/** O tour é o ÚNICO dialog do painel do demo durante este spec (tenant com
 *  assinatura ativa — sem modal de planos; avaliação suprimida acima; o
 *  drawer mobile só abre sob demanda). */
function tourDialog(page: Page) {
  return page.getByRole('dialog');
}

test('tour abre na primeira visita, navega até o fim e não volta depois de concluir', async ({
  page,
}) => {
  await loginDemo(page);

  const dialog = tourDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Bem-vindo(a) ao painel')).toBeVisible();
  await expect(dialog).toContainText('Etapa 1 de 11');

  // Voltar desabilitado no primeiro passo.
  await expect(dialog.getByRole('button', { name: 'Voltar' })).toBeDisabled();

  // Avança até a última etapa.
  for (let expected = 2; expected <= 11; expected += 1) {
    await dialog.getByRole('button', { name: 'Próximo' }).click();
    await expect(dialog).toContainText(`Etapa ${expected} de 11`);
  }

  // Na última etapa o botão vira Concluir.
  await expect(dialog.getByText('Tudo pronto!')).toBeVisible();
  await dialog.getByRole('button', { name: 'Concluir' }).click();
  await expect(dialog).toHaveCount(0);

  // Persistiu: recarregar não traz o tour de volta.
  await page.reload();
  await page.waitForURL('**/painel');
  await expect(tourDialog(page)).toHaveCount(0);
});

test('Voltar retorna etapas e Pular tour dispensa o tour de vez', async ({ page }) => {
  await loginDemo(page);

  const dialog = tourDialog(page);
  await expect(dialog).toBeVisible();

  // Avança um passo e volta.
  await dialog.getByRole('button', { name: 'Próximo' }).click();
  await expect(dialog).toContainText('Etapa 2 de 11');
  await dialog.getByRole('button', { name: 'Voltar' }).click();
  await expect(dialog).toContainText('Etapa 1 de 11');

  // Pular tour fecha E persiste.
  await dialog.getByRole('button', { name: 'Pular tour' }).click();
  await expect(dialog).toHaveCount(0);

  await page.reload();
  await page.waitForURL('**/painel');
  await expect(tourDialog(page)).toHaveCount(0);
});

test('tour cabe na tela do celular sem rolagem horizontal', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginDemo(page);

  const dialog = tourDialog(page);
  await expect(dialog).toBeVisible();

  // O dialog inteiro fica dentro do viewport (nada cortado em cima/baixo).
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390 + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(844 + 1);

  // Nenhuma rolagem horizontal no documento com o tour aberto.
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const doc = document.documentElement;
        return doc.scrollWidth - doc.clientWidth;
      }),
    )
    .toBeLessThanOrEqual(1);

  // Navega até a última etapa no celular e conclui.
  for (let i = 0; i < 10; i += 1) {
    await dialog.getByRole('button', { name: 'Próximo' }).click();
  }
  await dialog.getByRole('button', { name: 'Concluir' }).click();
  await expect(dialog).toHaveCount(0);
});
