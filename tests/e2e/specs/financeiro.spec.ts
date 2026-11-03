import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import Stripe from 'stripe';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E da área Financeiro do painel (substitui a antiga aba "Cartões"):
 * página REAL, banco REAL e Stripe REAL EM MODO DE TESTE — a única coisa
 * "mockada" é o MUNDO STRIPE ao redor: o teste cria um customer de teste
 * (nenhuma cobrança — criar customer e listar faturas vazias não custa e
 * não cobra nada) e semeia o espelho local com as MESMAS regras que o
 * webhook aplicaria. O fluxo de cobrança em si é coberto por vitest com o
 * SDK mockado — aqui nenhum botão de pagamento é clicado.
 *
 * A suíte de vitest cobre o resto do pipeline (links oficiais de ver/
 * baixar inclusos — apps/web/src/lib/billing/financeiro.integration.test.ts).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

// A 1ª renderização do /painel/financeiro no dev server compila a página
// a frio + faz chamadas REAIS à Stripe (11s na 1ª visita) — o teto padrão
// de 30s estouraria com o teste inteiro verde. Teto folgado, o objetivo
// do teste é o estado honesto, não velocidade.
test.setTimeout(120_000);

const runId = Date.now().toString(36);
const MAILER_CONFIGURED = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM?.trim());

// Épocas (s) da janela real: competência passada (quitada) e atual (aberta).
const NOW = Math.floor(Date.now() / 1000);
const PERIOD = 30 * 86_400;

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? '');
const createdCustomerIds: string[] = [];

test.beforeEach(async ({ page }) => {
  await acceptCookieConsent(page);
});

test.afterAll(async () => {
  // Limpa os customers de teste criados nesta execução (modo de teste da
  // Stripe — evita acúmulo na conta do dono).
  for (const id of createdCustomerIds) {
    try {
      await stripe.customers.del(id);
    } catch {
      // Já apagado ou inalcançável — seguir em frente.
    }
  }
});

/** Fixture do gate de confirmação: verifica o e-mail direto no banco
 * (mesmo efeito do clique no link — não há mailer real no CI). */
async function markEmailVerified(email: string): Promise<void> {
  const { prisma } = await import('@smartatende/database');
  await prisma.user.update({ where: { email }, data: { emailVerifiedAt: new Date() } });
  await prisma.$disconnect();
}

/** Registra um tenant NOVO e volta ao painel logado. */
async function registerNewTenant(page: Page, email: string, tenantName: string): Promise<void> {
  await page.goto('/registrar');
  await page.getByLabel('Seu nome').fill('Ana Financeiro');
  await page.getByLabel('Nome da empresa').fill(tenantName);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill('Senha123');
  await page.getByRole('button', { name: 'Criar conta' }).click();

  if (MAILER_CONFIGURED) {
    await page.waitForURL('**/verificar-email');
    await markEmailVerified(email);
    await page.goto('/entrar');
    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Senha', { exact: true }).fill('Senha123');
    await page.getByRole('button', { name: 'Entrar' }).click();
  }

  await page.waitForURL('**/painel');
}

/** Dispensa os modais do 1º login: o gate de planos ("Agora não") e a
 * configuração obrigatória da empresa (tenant novo, nada configurado).
 * Fechar marca o timestamp da cadência de 5 minutos — o modal não reabre
 * nas navegações seguintes deste teste. */
async function dismissFirstLoginModals(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Agora não' }).click();
  await expect(page.getByText('Ative um plano para continuar')).toHaveCount(0);
  // A configuração obrigatória da empresa abre no PRÓXIMO load (tenant
  // novo, nada configurado). Fechar marca o timestamp da cadência de 5
  // minutos — o modal não reabre nas navegações seguintes deste teste.
  await page.reload();
  const empresa = page.getByRole('dialog');
  await expect(empresa).toBeVisible();
  await empresa.getByRole('button', { name: 'Fechar configuração' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/**
 * Customer REAL em modo de teste (nada é cobrado) — o id entra na linha
 * Subscription para a página conversar com a Stripe de verdade.
 */
async function createTestCustomer(label: string): Promise<string> {
  const customer = await stripe.customers.create({
    email: `e2e-financeiro-${runId}@teste.smartatende.local`,
    metadata: { e2e: 'financeiro', label },
  });
  createdCustomerIds.push(customer.id);
  return customer.id;
}

/**
 * Dá ao tenant recém-registrado o estado pós-checkout: assinatura ACTIVE
 * com o customer REAL + espelho local com as faturas que o webhook teria
 * gravado (competência passada QUITADA, atual ABERTA com vencimento
 * futuro). A Stripe de verdade responde lista VAZIA (customer novo) — a
 * auto-cura da leitura não altera as linhas semeadas (regras monotônicas).
 */
async function seedActiveSubscription(tenantName: string, customerId: string): Promise<void> {
  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findFirstOrThrow({ where: { name: tenantName } });
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  await prisma.subscription.upsert({
    where: { tenantId: tenant.id },
    create: {
      tenantId: tenant.id,
      planId: starter.id,
      status: 'ACTIVE',
      stripeCustomerId: customerId,
      stripeSubscriptionId: `sub_e2e_${runId}_${tenant.slug}`,
      currentPeriodStart: new Date((NOW - PERIOD) * 1000),
      currentPeriodEnd: new Date((NOW + PERIOD) * 1000),
    },
    update: {
      status: 'ACTIVE',
      stripeCustomerId: customerId,
      stripeSubscriptionId: `sub_e2e_${runId}_${tenant.slug}`,
      currentPeriodStart: new Date((NOW - PERIOD) * 1000),
      currentPeriodEnd: new Date((NOW + PERIOD) * 1000),
    },
  });

  await prisma.billingInvoice.createMany({
    data: [
      {
        tenantId: tenant.id,
        stripeInvoiceId: `in_pago_e2e_${runId}_${tenant.slug}`,
        periodStart: new Date((NOW - PERIOD) * 1000),
        periodEnd: new Date(NOW * 1000),
        issuedAt: new Date((NOW - PERIOD) * 1000),
        amountDueCents: 4900,
        currency: 'BRL',
        status: 'PAID',
        dueDate: new Date((NOW - PERIOD + 3 * 86_400) * 1000),
        paidAt: new Date((NOW - PERIOD + 60) * 1000),
      },
      {
        tenantId: tenant.id,
        stripeInvoiceId: `in_aberta_e2e_${runId}_${tenant.slug}`,
        periodStart: new Date(NOW * 1000),
        periodEnd: new Date((NOW + PERIOD) * 1000),
        issuedAt: new Date(NOW * 1000),
        amountDueCents: 4900,
        currency: 'BRL',
        status: 'OPEN',
        dueDate: new Date((NOW + 7 * 86_400) * 1000),
      },
    ],
  });
  await prisma.$disconnect();
}

test('financeiro: visão geral do espelho, faturas quitadas x abertas e estado honesto dos cartões', async ({
  page,
}) => {
  const email = `fin-${runId}@teste.smartatende.local`;
  const tenantName = `Nova Clínica Financeiro ${runId}`;
  await registerNewTenant(page, email, tenantName);
  await dismissFirstLoginModals(page);
  await seedActiveSubscription(tenantName, await createTestCustomer('visao-geral'));

  await page.goto('/painel/financeiro');
  await expect(page.getByRole('heading', { name: 'Financeiro' })).toBeVisible();

  // Visão geral montada no SERVIDOR a partir do espelho sincronizado.
  const overview = page.getByRole('region', { name: 'Visão geral' });
  await expect(overview.getByText('Situação da assinatura')).toBeVisible();
  await expect(overview.getByText('Em dia')).toBeVisible();
  await expect(overview.getByText('Starter')).toBeVisible();
  await expect(overview.getByText('Última mensalidade paga')).toBeVisible();
  await expect(overview.getByText(/R\$\s*49,00/).first()).toBeVisible();
  // A fatura aberta com vencimento futuro é a próxima cobrança.
  await expect(overview.getByText('Fatura em aberto')).toBeVisible();
  await expect(overview.getByText('1 fatura(s)')).toBeVisible();

  // Histórico: a quitada tem competência, valor, status e confirmação; a
  // aberta mostra o status honesto. Nenhuma linha tem botão de cobrança
  // (a gestão de pagamento fica só no método de pagamento) e, sem faturas
  // na Stripe, os links oficiais ficam honestamente ausentes ("—").
  const tabela = page.getByRole('region', { name: 'Faturas' });
  await expect(tabela.getByRole('row', { name: /Paga/ })).toBeVisible();
  await expect(tabela.getByRole('row', { name: /Em aberto/ })).toBeVisible();
  await expect(tabela.getByRole('row', { name: /R\$\s*49,00/ })).toHaveCount(2);
  await expect(tabela.getByRole('button', { name: /Pagar|Cobrar/ })).toHaveCount(0);

  // Método de pagamento: customer real sem cartões → estado vazio honesto.
  await expect(page.getByText('Nenhum cartão salvo ainda')).toBeVisible();
});

test('financeiro: Stripe sem o customer mostra estado honesto — nunca inventa faturas', async ({
  page,
}) => {
  const email = `fin-deg-${runId}@teste.smartatende.local`;
  const tenantName = `Nova Clínica Degradada ${runId}`;
  await registerNewTenant(page, email, tenantName);
  await dismissFirstLoginModals(page);
  // customer INEXISTENTE na Stripe (nunca criado): a leitura falha de
  // verdade — a página degrada com a mensagem genérica e NÃO mostra a
  // visão geral (nada de estado inventado).
  await seedActiveSubscription(tenantName, `cus_invalido_${runId}`);

  await page.goto('/painel/financeiro');
  await expect(page.getByRole('heading', { name: 'Financeiro' })).toBeVisible();
  await expect(
    page.getByText(
      'Não foi possível carregar seus dados financeiros. Tente novamente em instantes.',
    ),
  ).toBeVisible();
  await expect(
    page.getByText('Não foi possível carregar seus cartões. Tente novamente em instantes.'),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Visão geral' })).toHaveCount(0);
  await expect(page.getByText('Nenhuma fatura ainda')).toBeVisible();
});

test.describe('financeiro no mobile', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('visão geral e tabela de faturas sem rolagem horizontal do documento', async ({ page }) => {
    const email = `fin-mob-${runId}@teste.smartatende.local`;
    const tenantName = `Nova Clínica Mobile ${runId}`;
    await registerNewTenant(page, email, tenantName);
    await dismissFirstLoginModals(page);
    await seedActiveSubscription(tenantName, await createTestCustomer('mobile'));

    await page.goto('/painel/financeiro');
    await expect(page.getByRole('heading', { name: 'Financeiro' })).toBeVisible();
    // "Em dia" aparece em DOIS cards (visão geral e método de pagamento) —
    // escopo na visão geral para o strict mode não reclamar.
    const overview = page.getByRole('region', { name: 'Visão geral' });
    await expect(overview.getByText('Em dia')).toBeVisible();
    await expect(page.getByText('Nenhum cartão salvo ainda')).toBeVisible();

    // A tabela (min-w 720px) rola DENTRO do próprio contêiner — o
    // documento inteiro nunca ganha barra horizontal.
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const doc = document.documentElement;
            return doc.scrollWidth - doc.clientWidth;
          }),
        { message: `rolagem horizontal em ${page.url()}`, timeout: 10_000 },
      )
      .toBeLessThanOrEqual(0);
  });
});
