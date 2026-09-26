import type { Page } from '@playwright/test';

/**
 * Aceita o consentimento de cookies (LGPD) ANTES da navegação, semeando
 * exatamente o que o botão "Aceitar todos" grava (localStorage + cookie).
 * Cada teste ganha um context novo — sem isso, o modal `z-50`
 * (CookieConsent, root layout) cobre a página na primeira visita e
 * intercepta os cliques de todo spec que navega e interage.
 *
 * addInitScript roda em TODA navegação do page: uma chamada antes do
 * primeiro goto basta para o resto do teste. O caminho do modal em si é
 * coberto pelo theme.spec, que clica no botão real.
 */
export async function acceptCookieConsent(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('smartatende-consent', 'all');
    document.cookie = 'smartatende_consent=all; max-age=31536000; path=/; samesite=lax';
  });
}
