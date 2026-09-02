import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

/**
 * E2E do painel do cliente (Fase 4) com o usuário demo do seed: KPIs,
 * gráfico e indicadores são calculados do banco REAL do tenant (nada
 * mockado — spec §40). Cobre também as interações: seletor de período,
 * detalhe de conversa, busca com debounce, notificações e navegação.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@demo.atendeia.local';
const DEMO_PASSWORD = 'Demo1234';

/** Login do usuário demo (seed) e aterrissagem no painel. */
async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

test('visão geral mostra KPIs, gráfico e indicadores do tenant demo', async ({ page }) => {
  await loginDemo(page);

  await expect(page.getByRole('heading', { name: 'Olá, Dono 👋' })).toBeVisible();
  await expect(page.getByText('Aqui está o resumo do atendimento da Clínica Demo')).toBeVisible();

  // 4 KPIs reais (Conversas/Leads/Vendas/Receita) com comparativo.
  const kpis = page.locator('section[aria-label="Indicadores do período"]');
  await expect(kpis.getByText('Conversas', { exact: true })).toBeVisible();
  await expect(kpis.getByText('Leads', { exact: true })).toBeVisible();
  await expect(kpis.getByText('Vendas', { exact: true })).toBeVisible();
  await expect(kpis.getByText('Receita', { exact: true })).toBeVisible();
  await expect(kpis.getByText('vs. 30 dias anteriores').first()).toBeVisible();

  // Gráfico com dados reais (seed), nunca o estado vazio.
  await expect(page.locator('svg[aria-label^="Gráfico de conversas por dia"]')).toBeVisible();
  await expect(page.locator('svg[aria-label*="sem conversas"]')).toHaveCount(0);

  // Indicadores calculados no servidor.
  await expect(page.getByText('Taxa de resposta')).toBeVisible();
  await expect(page.getByText('Tempo médio de resposta')).toBeVisible();
  await expect(page.getByText('Satisfação')).toBeVisible();
  await expect(page.getByText('Crescimento mensal')).toBeVisible();

  // Conversas recentes reais, com linhas clicáveis.
  await expect(page.getByText('Conversas recentes')).toBeVisible();
  await expect(page.locator('a[href^="/painel/conversas/"]').first()).toBeVisible();
});

test('seletor de período 7/30/90 atualiza URL, estado ativo e gráfico', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('link', { name: '7 dias' }).click();
  await page.waitForURL('**/painel?periodo=7');
  await expect(page.getByRole('link', { name: '7 dias' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('svg[aria-label^="Gráfico de conversas por dia"]')).toBeVisible();

  await page.getByRole('link', { name: '90 dias' }).click();
  await page.waitForURL('**/painel?periodo=90');
  await expect(page.getByRole('link', { name: '90 dias' })).toHaveAttribute('aria-current', 'page');

  // 30 dias é o padrão: volta à URL limpa.
  await page.getByRole('link', { name: '30 dias' }).click();
  await page.waitForURL('**/painel');
  await expect(page.getByRole('link', { name: '30 dias' })).toHaveAttribute('aria-current', 'page');
});

test('conversa recente abre o detalhe com mensagens reais', async ({ page }) => {
  await loginDemo(page);

  await page.locator('a[href^="/painel/conversas/"]').first().click();
  await page.waitForURL(/\/painel\/conversas\/[0-9a-f-]{36}$/);

  await expect(page.getByRole('link', { name: 'Voltar para conversas' })).toBeVisible();
  // Mensagens reais do banco aparecem como balões na ordem.
  await expect(
    page.locator('[data-testid="message-bubble"], .rounded-bl-md, .rounded-br-md').first(),
  ).toBeVisible();
  // Composer honesto: envio chega com a integração do WhatsApp (spec §40).
  await expect(
    page.getByText(
      'O envio de mensagens pelo painel será habilitado junto com a integração do WhatsApp',
    ),
  ).toBeVisible();
});

test('busca do header navega para conversas com filtro e estado vazio', async ({ page }) => {
  await loginDemo(page);

  // Escopo `header`: a página /painel/conversas tem um segundo campo de
  // busca com o mesmo aria-label (strict mode quebraria).
  const search = page.locator('header').getByRole('searchbox', { name: 'Buscar conversas' });
  await search.fill('zzzz-inexistente');
  // Debounce de 400ms + navegação suave.
  await page.waitForURL('**/painel/conversas?q=zzzz-inexistente');
  await expect(page.getByText('Nenhuma conversa encontrada')).toBeVisible();
  await expect(search).toHaveValue('zzzz-inexistente');

  // Limpar filtros restaura a lista real.
  await page.getByRole('link', { name: 'Limpar filtros' }).click();
  await page.waitForURL('**/painel/conversas');
  await expect(page.getByText('Nenhuma conversa encontrada')).toHaveCount(0);
  await expect(page.locator('a[href^="/painel/conversas/"]').first()).toBeVisible();
});

test('sino mostra não lidas reais e leva ao filtro de não lidas', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('button', { name: /^Notificações:/ }).click();
  await expect(page.getByText('Não lidas', { exact: true })).toBeVisible();
  // O seed cria 4 conversas UNREAD para o tenant demo (itens dentro do
  // popup — escopo na lista `max-h-72`, exclusiva das notificações).
  const popupItems = page.locator('div.max-h-72 a[href^="/painel/conversas/"]');
  await expect(popupItems.first()).toBeVisible();
  expect(await popupItems.count()).toBe(4);

  await page.locator('a[href="/painel/conversas?status=UNREAD"]').click();
  await page.waitForURL('**/painel/conversas?status=UNREAD');
  await expect(page.getByText('Nenhuma conversa encontrada')).toHaveCount(0);
});

test('navegação lateral, integrações honestas e logout pelo menu do usuário', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('link', { name: 'Relatórios' }).click();
  await page.waitForURL('**/painel/relatorios');
  await expect(page.getByRole('heading', { name: 'Relatórios' })).toBeVisible();
  await expect(page.getByText('Receita total')).toBeVisible();
  await expect(page.locator('svg[aria-label^="Gráfico de conversas por dia"]')).toBeVisible();

  // Integrações mostram estado real (conectada OU não configurada —
  // nunca sucesso fake; os nomes dos cartões sempre aparecem).
  await page.getByRole('link', { name: 'Integrações' }).click();
  await page.waitForURL('**/painel/integracoes');
  // `exact`: quando não configurado, o nome das variáveis (ex.: OPENAI_API_KEY)
  // aparece em <code> e não deve casar com o título do cartão.
  await expect(page.getByText('WhatsApp Business API', { exact: true })).toBeVisible();
  await expect(page.getByText('OpenAI', { exact: true })).toBeVisible();
  await expect(page.getByText('Stripe', { exact: true })).toBeVisible();
  await expect(page.getByText('Resend (e-mail)', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Configurações' }).click();
  await page.waitForURL('**/painel/configuracoes');
  await expect(page.getByText('Plano Starter')).toBeVisible();
  await expect(page.getByText('Meu perfil')).toBeVisible();

  // Sair está dentro do menu do usuário (revalida sessão no servidor).
  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.waitForURL('/');
  await expect(
    page.getByRole('heading', { name: 'Seu atendimento no WhatsApp, 24 horas por dia, com IA' }),
  ).toBeVisible();
});
