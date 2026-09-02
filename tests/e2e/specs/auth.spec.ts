import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test } from '@playwright/test';

/**
 * E2E da autenticação (Fase 2) contra o banco REAL: registro cria
 * usuário + empresa + plano no Postgres; login/logout mexem em sessão
 * real. Emails únicos por execução para não acumular rate limit.
 *
 * O Redis de dev tem os contadores de rate limit zerados no início para
 * a suíte não se auto-bloquear entre execuções (janela de 15 min).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36);
const DEMO_EMAIL = 'owner@demo.atendeia.local';
const DEMO_PASSWORD = 'Demo1234';

function baseOrigin(): string {
  const baseURL = test.info().project.use.baseURL ?? 'http://localhost:3100';
  return new URL(baseURL).origin;
}

test.beforeAll(async () => {
  const url = process.env.REDIS_URL;
  if (url) {
    const redis = new Redis(url, { maxRetriesPerRequest: 1 });
    const keys = await redis.keys('ratelimit:*');
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  }
});

test('painel sem sessão redireciona para /entrar', async ({ page }) => {
  await page.goto('/painel');
  await page.waitForURL('**/entrar');
  await expect(page.getByRole('heading', { name: 'Bem-vindo de volta' })).toBeVisible();
});

test('cookie de sessão inválida não autentica: cai de volta em /entrar', async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: 'atendeia_session', value: 'token-falsificado', url: baseOrigin() }]);
  await page.goto('/painel');
  await page.waitForURL('**/entrar');
});

test('registro cria empresa real e cai no painel com dados do banco', async ({ page }) => {
  const email = `maria-${runId}@teste.atendeia.local`;
  await page.goto('/registrar');
  await page.getByLabel('Seu nome').fill('Maria Teste');
  await page.getByLabel('Nome da empresa').fill(`Clínica Teste ${runId}`);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill('Senha123');
  await page.getByRole('button', { name: 'Criar conta' }).click();

  await page.waitForURL('**/painel');

  // Tenant novo nasce sem assinatura → o modal de planos abre no primeiro
  // login (requisito da Fase 3). Ele põe o conteúdo atrás em aria-hidden,
  // então dispensa antes de assertar o painel.
  await page.getByRole('button', { name: 'Agora não' }).click();
  await expect(page.getByText('Ative um plano para continuar')).toHaveCount(0);

  // Painel real: empresa vem do banco (saudação), nada mockado (spec §40).
  await expect(
    page.getByText(`Aqui está o resumo do atendimento da Clínica Teste ${runId}`),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Olá, Maria 👋' })).toBeVisible();

  // Plano e preço reais do banco ficam em Configurações.
  await page.goto('/painel/configuracoes');
  await expect(page.getByText('Plano Starter')).toBeVisible();
  await expect(page.getByText(/R\$\s*99,00/)).toBeVisible();
});

test('login com senha errada mostra erro e não cria sessão', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(`errada-${runId}@teste.atendeia.local`);
  await page.getByLabel('Senha').fill('SenhaErrada1');
  await page.getByRole('button', { name: 'Entrar' }).click();

  await expect(page.getByText('E-mail ou senha inválidos.')).toBeVisible();
  expect(page.url()).toContain('/entrar');

  // Sem sessão: cookie não foi criado.
  const cookies = await page.context().cookies();
  expect(cookies.some((cookie) => cookie.name === 'atendeia_session')).toBe(false);
});

test('login do usuário demo (seed) e logout revogam a sessão', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();

  await page.waitForURL('**/painel');
  await expect(page.getByText('Aqui está o resumo do atendimento da Clínica Demo')).toBeVisible();

  // Sair fica dentro do menu do usuário (abre antes de clicar).
  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.waitForURL('/');
  await expect(
    page.getByRole('heading', { name: 'Seu atendimento no WhatsApp, 24 horas por dia, com IA' }),
  ).toBeVisible();

  // Cookie removido: /painel volta a redirecionar.
  await page.goto('/painel');
  await page.waitForURL('**/entrar');
});

test('registrar com plano da URL mostra o plano no formulário', async ({ page }) => {
  await page.goto('/registrar?plano=PRO');
  await expect(page.getByText('Plano escolhido')).toBeVisible();
  await expect(page.getByText('Pro')).toBeVisible();
});

test('entrar/registrar com sessão ativa redirecionam para /painel', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');

  await page.goto('/entrar');
  await page.waitForURL('**/painel');

  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.waitForURL('/');
});
