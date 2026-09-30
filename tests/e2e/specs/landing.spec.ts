import { expect, test } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

test('landing renderiza hero e planos reais do banco em pt-BR', async ({ page }) => {
  await acceptCookieConsent(page); // modal LGPD cobre a página num context novo
  await page.goto('/');

  await expect(
    page.getByRole('heading', { name: 'Seu atendimento no WhatsApp, 24 horas por dia, com IA' }),
  ).toBeVisible();

  await expect(page.getByRole('heading', { name: 'Planos' })).toBeVisible();

  // Planos vêm do seed no Postgres — o preço do STARTER (R$ 49,00) tem que
  // aparecer. O \s cobre o no-break space do toLocaleString pt-BR.
  await expect(page.getByText(/R\$\s*49,00/)).toBeVisible();

  // O cadastro existe de verdade — os CTAs levam a /registrar e o texto
  // divulga o teste grátis dos planos (Frente 4).
  await expect(page.getByText(/15 dias de teste em todos os planos/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Escolher Starter' })).toBeVisible();
});
