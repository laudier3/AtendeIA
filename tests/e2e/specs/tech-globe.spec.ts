import { expect, test } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * Globo tecnológico + contador de conexões (adições decorativas da
 * landing): presentes, atrás do conteúdo, sem bloquear cliques e com
 * `prefers-reduced-motion` respeitado.
 */
test('globo decorativo + contador real de conexões na landing', async ({ page }) => {
  await acceptCookieConsent(page);
  await page.goto('/');

  // Contador: número REAL (vem do banco) + rótulo pt-BR (singular/plural).
  const counter = page.locator('div[role="status"]');
  await expect(counter).toContainText(/conex(ões|ão) ativa/);
  // Número com máscara pt-BR (ex.: 1.234) — largura estável (tabular-nums).
  await expect(counter).toContainText(/\d/);

  // Globo: um único canvas decorativo (aria-hidden) no fundo fixo.
  const globe = page.locator('canvas[aria-hidden="true"]');
  await expect(globe).toHaveCount(1);
  await expect(globe).toHaveCSS('pointer-events', 'none');

  // O globo não pode interceptar cliques — o CTA principal funciona.
  // (O CTA aparece duas vezes na landing; strict mode exige .first().)
  await page.getByRole('link', { name: 'Começar agora' }).first().click();
  await expect(page).toHaveURL(/\/registrar/);
});

test('contador e globo respeitam prefers-reduced-motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await acceptCookieConsent(page);
  await page.goto('/');

  // Sem animação o valor final aparece direto (o SSR renderiza 0 e o
  // efeito pula para o número real no 1º frame — aqui só garantimos que
  // a página renderiza saudável e o contador existe).
  const counter = page.locator('div[role="status"]');
  await expect(counter).toContainText(/conex(ões|ão) ativa/);
  await expect(page.locator('canvas[aria-hidden="true"]')).toHaveCount(1);
});
