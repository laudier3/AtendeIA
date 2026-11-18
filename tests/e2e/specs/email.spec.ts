import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E dos e-mails (Fase 8) contra o banco REAL. Toda a suíte ramifica
 * pelo estado real do mailer (spec §40 — degradação honesta, nunca fingir
 * sucesso):
 * - SEM Resend: pedido de reset e envio de campanha mostram a mensagem
 *   honesta de "não configurado" (e nada é gravado);
 * - COM Resend: mensagens genéricas de anti-enumeração / sucesso.
 * Links inválidos (redefinir-senha, confirmar-email, descadastro) têm
 * desfecho determinístico nos DOIS ambientes.
 *
 * Rate limits de dev zerados + campanhas do tenant demo limpas no início
 * (cota mensal do Starter é 1 — sobras de execuções esconderiam o envio).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36);
const DEMO_EMAIL = 'owner@demo.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';
const MAILER_CONFIGURED = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM?.trim());

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria form/botões num context novo — alguns
  // testes navegam direto (recuperar-senha, redefinir, descadastro).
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
  const url = process.env.REDIS_URL;
  if (url) {
    const redis = new Redis(url, { maxRetriesPerRequest: 1 });
    const keys = await redis.keys('ratelimit:*');
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  }

  // Campanhas do tenant demo: execuções anteriores consumiriam a cota
  // mensal do plano Starter (1/mês) e o rate limit de dev (5/hora).
  const { prisma } = await import('@smartatende/database');
  const demo = await prisma.tenant.findUnique({ where: { slug: 'demo' } });
  if (demo) {
    await prisma.campaign.deleteMany({ where: { tenantId: demo.id } });
  }
  await prisma.$disconnect();
});

test('recuperar senha: resposta honesta por ambiente (nunca finge sucesso)', async ({ page }) => {
  await page.goto('/recuperar-senha');
  await page.getByLabel('E-mail').fill(`alguem-${runId}@teste.smartatende.local`);
  await page.getByRole('button', { name: /Enviar link|Recuperar senha/ }).click();

  if (MAILER_CONFIGURED) {
    // Anti-enumeração: sucesso genérico para qualquer e-mail (spec §7).
    await expect(
      page.getByText(
        'Se este e-mail estiver cadastrado, você receberá um link para redefinir sua senha em instantes.',
      ),
    ).toBeVisible();
  } else {
    // Falha-fechada: aviso honesto de ambiente sem mailer (spec §40).
    await expect(
      page.getByText(
        'O envio de e-mails não está configurado neste ambiente. Entre em contato com o suporte.',
      ),
    ).toBeVisible();
  }
});

test('redefinir-senha com token inválido mostra aviso genérico', async ({ page }) => {
  await page.goto('/redefinir-senha?token=token-invalido-e2e');
  await expect(
    page.getByText(
      'Link inválido, expirado ou já utilizado. Solicite uma nova recuperação de senha.',
    ),
  ).toBeVisible();
});

test('link de confirmação inválido mostra banner em /entrar', async ({ page }) => {
  await page.goto('/entrar?confirmacao=invalida');
  await expect(
    page.getByText('Link de confirmação inválido ou expirado. Tente entrar para reenviar o link.'),
  ).toBeVisible();
});

test('campanhas: página no painel e envio honesto por ambiente', async ({ page }) => {
  await loginDemo(page);

  await page.getByRole('link', { name: 'Marketing Autônomo' }).click();
  await page.waitForURL('**/painel/campanhas');
  // level 2: o header do painel também tem um <h1> "Marketing Autônomo"
  // (título da página) — sem o level o strict mode pega 2 elementos.
  await expect(page.getByRole('heading', { name: 'Marketing Autônomo', level: 2 })).toBeVisible();

  await page.getByLabel('Assunto').fill(`Campanha e2e ${runId}`);
  await page.getByLabel('Conteúdo').fill('Conteúdo da campanha de teste.');
  // Seletor de emojis também nos campos de e-mail (assunto + conteúdo):
  // o botão do ASSUNTO é o primeiro do formulário.
  await page.getByLabel('Assunto').press('End');
  await page.locator('button[aria-label="Abrir seletor de emojis"]').first().click();
  await page.getByRole('button', { name: 'Inserir emoji: foguete' }).click();
  await expect(page.getByLabel('Assunto')).toHaveValue(`Campanha e2e ${runId}🚀`);
  // exact: o label do consentimento também contém "destinatários".
  await page
    .getByLabel('Destinatários', { exact: true })
    .fill(`campanha-${runId}@teste.smartatende.local`);
  await page.getByLabel(/Confirmo que os destinatários consentiram/).check();
  await page.getByRole('button', { name: 'Enviar campanha' }).click();

  if (MAILER_CONFIGURED) {
    await expect(page.getByText('Campanha enviada para 1 destinatário(s).')).toBeVisible();
  } else {
    // Sem mailer nada é criado (falha-fechada): mensagem honesta e o
    // histórico continua vazio (a lista é unificada e-mail+WhatsApp desde
    // a Fase 9 — o estado vazio virou "Nenhuma campanha criada").
    await expect(
      page.getByText(
        'Serviço de e-mail não configurado (RESEND_API_KEY e RESEND_FROM). A campanha não foi enviada.',
      ),
    ).toBeVisible();
    await expect(page.getByText('Nenhuma campanha criada')).toBeVisible();
  }
});

test('descadastro com token inválido mostra aviso público', async ({ page }) => {
  await page.goto('/api/descadastro?token=token-invalido-e2e');
  await page.waitForURL('**/descadastro-confirmado?status=invalido');
  await expect(
    page.getByText(
      'Link inválido ou já expirado. Se você deseja parar de receber e-mails, use o link de descadastro de uma mensagem recente.',
    ),
  ).toBeVisible();
});
