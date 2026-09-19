import { expect, test } from '@playwright/test';

test('toggle de tema: escuro por padrão, alterna otimista e persiste no cookie', async ({
  page,
}) => {
  // Qualquer erro de hidratação falha o teste (a troca de tema é o caso
  // clássico de mismatch: o servidor renderiza dark e o cliente ajusta).
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));

  await page.goto('/');
  const html = page.locator('html');

  // O diálogo de consentimento (z-50) cobre a página num contexto novo —
  // aceitar antes de interagir com o toggle.
  await page.getByRole('button', { name: 'Aceitar todos' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  // Default: escuro (visual atual preservado).
  await expect(html).toHaveClass(/dark/);

  const toggle = page.getByRole('button', { name: 'Mudar para tema claro' });
  await expect(toggle).toBeVisible();
  await toggle.click();

  // Otimista: a classe muda na hora, antes da resposta da action.
  await expect(html).not.toHaveClass(/dark/);

  // Cookie não-httpOnly gravado pela server action (o script anti-flash
  // do <head> lê document.cookie — httpOnly quebraria o mecanismo).
  const cookies = await page.context().cookies('http://localhost:3100');
  const themeCookie = cookies.find((cookie) => cookie.name === 'smartatende_theme');
  expect(themeCookie?.value).toBe('light');
  expect(themeCookie?.httpOnly).toBe(false);

  // Recarrega e o tema persiste sem flash (aplicado pelo script inline).
  await page.reload();
  await expect(html).not.toHaveClass(/dark/);

  // Mockups da landing continuam escuros: os wrappers `.dark` aninhados
  // (chat, celular e janela do dashboard) mantêm a aparência de screenshot.
  expect(await page.locator('div.dark').count()).toBeGreaterThanOrEqual(3);

  // Volta para o escuro.
  await page.getByRole('button', { name: 'Mudar para tema escuro' }).click();
  await expect(html).toHaveClass(/dark/);

  expect(pageErrors).toEqual([]);
});
