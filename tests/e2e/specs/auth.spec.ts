import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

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
const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';
// Fase 8 (spec §5): com mailer configurado o cadastro NÃO abre sessão —
// o link de confirmação vira o gate. Sem mailer, o fluxo antigo segue.
const MAILER_CONFIGURED = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM?.trim());

function baseOrigin(): string {
  const baseURL = test.info().project.use.baseURL ?? 'http://localhost:3100';
  return new URL(baseURL).origin;
}

/**
 * Fixture do gate de confirmação: sem mailer real para entregar o link no
 * CI, marca o e-mail como verificado direto no banco (mesmo efeito do
 * clique no link) para o teste seguir pelo login.
 */
async function markEmailVerified(email: string): Promise<void> {
  const { prisma } = await import('@smartatende/database');
  await prisma.user.update({ where: { email }, data: { emailVerifiedAt: new Date() } });
  await prisma.$disconnect();
}

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria form/botões num context novo.
  await acceptCookieConsent(page);
});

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

// Login com Google: o botão é controlado pelas DUAS credenciais no .env
// (degradação honesta). Um estado depende de config, o outro da ausência
// dela — cada teste pula quando o seu estado não vale neste ambiente.
const GOOGLE_CONFIGURED = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

test('botão "Continuar com Google" aparece com o OAuth configurado', async ({ page }) => {
  test.skip(!GOOGLE_CONFIGURED, 'GOOGLE_CLIENT_ID/SECRET não estão no .env');
  await page.goto('/entrar');
  await expect(page.getByRole('link', { name: 'Continuar com Google' })).toBeVisible();
});

test('botão "Continuar com Google" NÃO aparece sem o OAuth configurado', async ({ page }) => {
  test.skip(GOOGLE_CONFIGURED, 'GOOGLE_CLIENT_ID/SECRET estão no .env');
  await page.goto('/entrar');
  await expect(page.getByRole('link', { name: 'Continuar com Google' })).toHaveCount(0);
});

test('cookie de sessão inválida não autentica: cai de volta em /entrar', async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: 'smartatende_session', value: 'token-falsificado', url: baseOrigin() }]);
  await page.goto('/painel');
  await page.waitForURL('**/entrar');
});

test('registro cria empresa real e cai no painel com dados do banco', async ({ page }) => {
  const email = `maria-${runId}@teste.smartatende.local`;
  await page.goto('/registrar');
  await page.getByLabel('Seu nome').fill('Maria Teste');
  await page.getByLabel('Nome da empresa').fill(`Clínica Teste ${runId}`);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill('Senha123');
  await page.getByRole('button', { name: 'Criar conta' }).click();

  if (MAILER_CONFIGURED) {
    // Gate de confirmação: sem sessão, cai na página de verificação.
    await page.waitForURL('**/verificar-email');
    await expect(page.getByRole('heading', { name: 'Confirme seu e-mail' })).toBeVisible();

    // Fixture: verifica no banco e entra pelo login (sem mailer real no CI).
    await markEmailVerified(email);
    await page.goto('/entrar');
    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Senha', { exact: true }).fill('Senha123');
    await page.getByRole('button', { name: 'Entrar' }).click();
  }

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
  await expect(page.getByText(/R\$\s*49,00/)).toBeVisible();
});

test('login com senha errada mostra erro e não cria sessão', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(`errada-${runId}@teste.smartatende.local`);
  await page.getByLabel('Senha', { exact: true }).fill('SenhaErrada1');
  await page.getByRole('button', { name: 'Entrar' }).click();

  await expect(page.getByText('E-mail ou senha inválidos.')).toBeVisible();
  expect(page.url()).toContain('/entrar');

  // Sem sessão: cookie não foi criado.
  const cookies = await page.context().cookies();
  expect(cookies.some((cookie) => cookie.name === 'smartatende_session')).toBe(false);
});

test('login do usuário demo (seed) e logout revogam a sessão', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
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
  // Escopo no badge: o prompt de segurança do Next (dev) injeta textos com
  // "Pro" como substring ("Agent prompt"/"Copy prompt").
  await expect(page.locator('p', { hasText: 'Plano escolhido' })).toContainText('Pro');
});

test('entrar/registrar com sessão ativa redirecionam para /painel', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');

  await page.goto('/entrar');
  await page.waitForURL('**/painel');

  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.waitForURL('/');
});
