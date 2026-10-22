import type { Page } from '@playwright/test';

/**
 * Aceita o consentimento de cookies (LGPD) ANTES da navegação, semeando
 * exatamente o que o botão "Aceitar todos" grava (localStorage + cookie).
 * Cada teste ganha um context novo — sem isso, o modal `z-50`
 * (CookieConsent, root layout) cobre a página na primeira visita e
 * intercepta os cliques de todo spec que navega e interage.
 *
 * Também marca o tour de onboarding como concluído: num context novo o
 * localStorage está vazio e o TourModal (z-[60]) abriria sobre o painel,
 * interceptando cliques de todo spec que loga. O fluxo REAL do tour é
 * coberto pelo tour.spec (que usa seedCookieConsentOnly — sem a chave).
 *
 * E suprime o modal de avaliação (RatingPromptDialog): num context novo o
 * usuário demo nasceria "nunca avaliou" e o modal abriria 1,2s depois do
 * login, interceptando cliques de todos os specs. O fluxo REAL da
 * avaliação é coberto pelo rating.spec (que usa seedCookieConsentOnly —
 * sem a chave de supressão).
 *
 * addInitScript roda em TODA navegação do page: uma chamada antes do
 * primeiro goto basta para o resto do teste. O caminho do modal em si é
 * coberto pelo theme.spec, que clica no botão real.
 */
export async function acceptCookieConsent(page: Page): Promise<void> {
  await seedCookieConsentOnly(page);
  await page.addInitScript(() => {
    localStorage.setItem('smartatende.tour.done', '1');
    localStorage.setItem('smartatende.rating.suppress', '1');
  });
}

/** Semeia SÓ o consentimento — deixa o tour de onboarding aparecer. */
export async function seedCookieConsentOnly(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('smartatende-consent', 'all');
    document.cookie = 'smartatende_consent=all; max-age=31536000; path=/; samesite=lax';
  });
}
