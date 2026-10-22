import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E do sistema de feedback (out/2026) contra o banco REAL:
 * 1. usuário do painel envia pelo menu (diálogo → sucesso → fecha);
 * 2. o link do chat de suporte abre o mesmo diálogo (sem enviar);
 * 3. o SUPER_ADMIN encontra o feedback na triagem, muda o status e vê a
 *    transição no histórico (AuditLog) + a badge atualizada na lista.
 *
 * Título único por execução: o teste do admin procura o envio do primeiro
 * teste; o afterAll remove a linha (a demo fica limpa). O contador de
 * rate limit do POST (5/hora por usuário) é zerado no início como nos
 * demais specs — a suíte não se auto-bloqueia entre execuções.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@demo.smartatende.local';
const ADMIN_EMAIL = 'admin@demo.smartatende.local';
const PASSWORD = 'Demo1234';
const TITLE = `E2E feedback ${Date.now().toString(36)}`;

async function login(page: Page, email: string): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  // Demo cai em /painel; o admin pode cair em /admin (não depende daqui).
  await page.waitForURL(/\/painel|\/admin/);
}

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria form/botões num context novo.
  await acceptCookieConsent(page);
});

test.beforeAll(async () => {
  const url = process.env.REDIS_URL;
  if (url) {
    const redis = new Redis(url, { maxRetriesPerRequest: 1 });
    const keys = await redis.keys('feedback:*');
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  }
});

test.afterAll(async () => {
  const { prisma } = await import('@smartatende/database');
  await prisma.feedback.deleteMany({ where: { title: TITLE } });
  await prisma.$disconnect();
});

test('usuário do painel envia feedback pelo menu (sucesso + origem automática)', async ({
  page,
}) => {
  await login(page, DEMO_EMAIL);

  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('menuitem', { name: 'Enviar feedback' }).click();

  const dialog = page.getByRole('dialog', { name: 'Enviar feedback' });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Categoria').selectOption('BUG');
  await dialog.getByLabel('Título').fill(TITLE);
  await dialog
    .getByLabel('Descrição')
    .fill('Ao salvar as configurações o botão não responde na primeira tentativa.');
  await dialog.getByLabel('Prioridade').selectOption('HIGH');
  await dialog.getByRole('radio', { name: '2 estrelas' }).click();

  // Origem declarada automaticamente (pathname da página atual).
  await expect(dialog.getByText(/Origem: \/painel/)).toBeVisible();

  await dialog.getByRole('button', { name: 'Enviar feedback' }).click();
  // O título do diálogo vira o do sucesso — o nome acessível muda junto.
  await expect(page.getByRole('dialog', { name: 'Feedback enviado!' })).toBeVisible();

  await page
    .getByRole('dialog', { name: 'Feedback enviado!' })
    .getByRole('button', { name: 'Fechar' })
    .click();
  await expect(page.getByRole('dialog', { name: 'Feedback enviado!' })).toBeHidden();
});

test('o link do chat de suporte também abre o diálogo de feedback', async ({ page }) => {
  await login(page, DEMO_EMAIL);

  await page.getByRole('button', { name: 'Abrir suporte' }).click();
  const chat = page.getByRole('dialog', { name: 'Suporte smartatende' });
  await expect(chat).toBeVisible();

  await chat.getByRole('button', { name: 'Enviar feedback' }).click();
  const dialog = page.getByRole('dialog', { name: 'Enviar feedback' });
  await expect(dialog).toBeVisible();

  // Fecha sem enviar nada (o envio real é coberto pelo teste anterior).
  await dialog.getByRole('button', { name: 'Fechar envio de feedback' }).click();
  await expect(dialog).toBeHidden();
});

test('admin encontra o feedback, tria o status e vê o histórico', async ({ page }) => {
  await login(page, ADMIN_EMAIL);
  await page.goto('/admin/feedback');

  const search = page.getByLabel('Buscar por título, descrição ou autor');
  await search.fill(TITLE);
  await page.getByRole('button', { name: 'Buscar' }).click();

  await expect(page.getByRole('link', { name: TITLE })).toBeVisible();
  await page.getByRole('link', { name: TITLE }).click();
  await page.waitForURL('**/admin/feedback/**');

  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();

  // Triagem: status → Em análise (server action auditada).
  await page.getByLabel('Status').selectOption('IN_ANALYSIS');
  await page.getByRole('button', { name: 'Salvar triagem' }).click();
  await expect(page.getByText('Triagem salva.')).toBeVisible();

  // Histórico registra a transição com o nome do admin (AuditLog).
  await expect(page.getByText(/Status:.*Recebido.*Em análise.*Admin do SaaS/)).toBeVisible();

  // A lista reflete o novo status na badge da linha.
  await page.getByRole('link', { name: /Voltar para feedbacks/ }).click();
  await page.waitForURL('**/admin/feedback');
  await expect(page.getByRole('link', { name: TITLE })).toBeVisible();
  const row = page.getByRole('link', { name: TITLE }).locator('..').locator('..');
  await expect(row.getByText('Em análise', { exact: true })).toBeVisible();
});
