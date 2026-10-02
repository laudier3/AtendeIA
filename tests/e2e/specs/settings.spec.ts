import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E das configurações da empresa: o número do WhatsApp (que irá
 * responder e receber as conversas) é salvo no banco REAL, persiste no
 * reload, aparece na página Conversas e valida formato E.164 com erro de
 * campo — nunca dado fake (spec §40).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria form/botões num context novo.
  await acceptCookieConsent(page);
});

async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

test.beforeAll(async () => {
  // Estado inicial determinístico: uma execução abortada anterior pode ter
  // deixado avatar salvo no demo (o botão do perfil muda de "Adicionar foto"
  // para "Trocar foto" — e o teste do ícone parte de "sem foto").
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.user.findFirst({ where: { email: DEMO_EMAIL } });
  if (demo?.avatarUrl) {
    await prisma.user.update({ where: { id: demo.id }, data: { avatarUrl: null } });
  }
  await prisma.$disconnect();
});

test.afterAll(async () => {
  // O número de teste é config de negócio — não deve ficar no demo.
  const { prisma } = await import('@smartatende/database');
  await prisma.tenant.update({ where: { slug: 'demo' }, data: { whatsappNumber: null } });
  // Mesma garantia para o avatar (a limpeza do teste passa pela UI; se o
  // teste falhar no meio, o banco não fica sujo para a próxima execução).
  const demo = await prisma.user.findFirst({ where: { email: DEMO_EMAIL } });
  if (demo?.avatarUrl) {
    await prisma.user.update({ where: { id: demo.id }, data: { avatarUrl: null } });
  }
  await prisma.$disconnect();
});

test('seção Meu perfil renderiza com os campos do perfil', async ({ page }) => {
  // Regressão: o servidor rodando com cliente Prisma ANTERIOR a uma
  // migração falha aqui (select de colunas novas → 500/SSR vazio).
  await loginDemo(page);
  await page.goto('/painel/configuracoes');

  await expect(page.locator('#perfil')).toBeVisible();
  await expect(page.getByLabel('Telefone')).toBeVisible();
  await expect(page.getByLabel('CEP')).toBeVisible();
  await expect(page.getByLabel('CPF/CNPJ')).toBeVisible();
  // Escopado ao card: o formulário da empresa também tem "Salvar alterações".
  await expect(
    page.locator('#perfil').getByRole('button', { name: 'Salvar alterações' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Adicionar foto' })).toBeVisible();
});

test('foto de perfil aparece no ícone do usuário em todas as páginas', async ({ page }) => {
  await loginDemo(page);
  await page.goto('/painel/configuracoes');

  const userMenuTrigger = page.getByRole('button', { name: 'Menu do usuário' });

  // Sem foto, o ícone mostra as iniciais (fallback) — nenhuma imagem.
  await expect(userMenuTrigger.locator('img')).toHaveCount(0);

  // Upload de PNG real de 1×1 (validação de magic bytes é no backend).
  await page
    .locator('#avatar-upload')
    .setInputFiles(path.resolve(__dirname, '../fixtures/avatar.png'));
  await expect(page.getByText('Foto atualizada com sucesso.')).toBeVisible();

  // Mesma página: o ícone do header passa a mostrar a foto.
  await expect(userMenuTrigger.locator('img[src^="/uploads/avatars/"]')).toBeVisible();

  // Visão geral e Conversas — o ícone aparece em qualquer página.
  await page.goto('/painel');
  await expect(userMenuTrigger.locator('img[src^="/uploads/avatars/"]')).toBeVisible();
  await expect(
    page.locator('a[title="Meu perfil e configurações"] img[src^="/uploads/avatars/"]'),
  ).toBeVisible(); // rodapé da sidebar

  await page.goto('/painel/conversas');
  await expect(userMenuTrigger.locator('img[src^="/uploads/avatars/"]')).toBeVisible();

  // Limpeza pela própria UI (remove arquivo E campo do banco).
  await page.goto('/painel/configuracoes');
  await page.getByRole('button', { name: 'Remover foto' }).click();
  await expect(page.getByText('Foto removida.')).toBeVisible();
  await expect(userMenuTrigger.locator('img')).toHaveCount(0);
});

test('número inválido mostra erro de campo e não persiste', async ({ page }) => {
  // Garante o estado inicial vazio no banco (independe do afterAll de uma
  // execução anterior abortada ter deixado o número salvo no demo).
  const { prisma } = await import('@smartatende/database');
  await prisma.tenant.update({ where: { slug: 'demo' }, data: { whatsappNumber: null } });
  await prisma.$disconnect();

  await loginDemo(page);
  await page.goto('/painel/configuracoes');

  await page.getByLabel('Número do WhatsApp').fill('119999');
  await page.getByRole('button', { name: 'Salvar número' }).click();
  await expect(
    page.getByText('Telefone deve estar no formato internacional: +55DDNNNNNNNNN'),
  ).toBeVisible();

  // A action retorna antes do update — nada persistido.
  await page.reload();
  await expect(page.getByLabel('Número do WhatsApp')).toHaveValue('');
});

test('número do WhatsApp salva, persiste e aparece em Conversas', async ({ page }) => {
  await loginDemo(page);
  await page.goto('/painel/configuracoes');

  await page.getByLabel('Número do WhatsApp').fill('+5511987654321');
  await page.getByRole('button', { name: 'Salvar número' }).click();
  await expect(page.getByText('Número do WhatsApp atualizado com sucesso.')).toBeVisible();

  // Persistido no banco: reload mostra o valor salvo.
  await page.reload();
  await expect(page.getByLabel('Número do WhatsApp')).toHaveValue('+5511987654321');

  // Exibido na página Conversas como o número do atendimento.
  await page.goto('/painel/conversas');
  await expect(page.getByText('Atendimento pelo número:')).toBeVisible();
  await expect(page.getByText('+5511987654321')).toBeVisible();
});

test('card Plano: controle de cancelamento não renderiza para a demo (assinatura fictícia sem Stripe)', async ({
  page,
}) => {
  // A demo tem linha de assinatura ACTIVE SEM stripeSubscriptionId (seed:
  // não se inventam IDs) — o gate anti-botão-morto deve esconder o
  // controle. REGRA do projeto: nunca clicar em botão que dispara API
  // live da Stripe; este teste só verifica visibilidade/ausência.
  await loginDemo(page);
  await page.goto('/painel/configuracoes');

  await expect(page.getByText(/^Plano /).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Gerenciar planos' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancelar assinatura' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Desfazer cancelamento' })).toHaveCount(0);
});
