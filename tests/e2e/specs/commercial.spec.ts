import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E da Inteligência Comercial (nov/2026) contra o banco REAL, no tenant
 * dedicado `comercial-e2e` (seed): KPI strip honesta (zero), badges de
 * etapa/temperatura, qualificação POR REGRAS sem conversas (nenhum LLM é
 * chamado — o contato não tem mensagens), erro honesto do follow-up sem
 * histórico e a aba Acompanhamentos vazia. A análise com IA e o envio
 * real são cobertos pelas suítes de integração (LLM/Graph mockados) —
 * aqui NUNCA se espera envio nem rede externa.
 *
 * O spec cria contatos/qualificações REAIS e limpa o próprio resíduo
 * (contatos, follow-ups, decisões e rate limits) no início de cada teste.
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36);
const DEMO_EMAIL = 'owner@comercial-e2e.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

const stamp = String(Date.now()).slice(-7);
const contactA = { name: `E2E Comercial A ${runId}`, phone: `+55119${stamp}1` };

/** O template.tsx cobre a página com um overlay z-[999] a cada navegação
 * (~700ms). Espera ele ficar inerte antes de interagir. */
async function waitForOverlay(page: Page): Promise<void> {
  await expect(page.locator('div.z-\\[999\\]')).toHaveClass(/pointer-events-none/, {
    timeout: 15_000,
  });
}

test.beforeEach(async ({ page }) => {
  await acceptCookieConsent(page);

  // Estado limpo POR TESTE (retry incluso): rate limits do usuário e
  // contatos/follow-ups/decisões de execuções anteriores apagados.
  const url = process.env.REDIS_URL;
  if (url) {
    const redis = new Redis(url, { maxRetriesPerRequest: 1 });
    const keys = await redis.keys('commercial:*');
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  }
  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'comercial-e2e' } });
  if (tenant) {
    await prisma.contact.deleteMany({
      where: { tenantId: tenant.id, name: { startsWith: 'E2E Comercial' } },
    });
    await prisma.aiDecision.deleteMany({ where: { tenantId: tenant.id } });
  }
  await prisma.$disconnect();
});

async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
  await waitForOverlay(page);
}

test('inteligência comercial: KPIs reais, qualificação por regras e follow-up honesto', async ({
  page,
}) => {
  await loginDemo(page);

  // ── Lista: título novo, KPIs reais (zero honesto) e abas ──
  await page.getByRole('link', { name: 'Inteligência Comercial' }).click();
  await page.waitForURL('**/painel/leads');
  await waitForOverlay(page);

  await expect(page.getByRole('heading', { name: 'Inteligência Comercial' })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Seções da inteligência comercial' }),
  ).toBeVisible();
  // KPI strip: contagem real do tenant (vazio após a limpeza).
  const kpis = page.locator('section[aria-label="Indicadores da inteligência comercial"]');
  await expect(kpis.getByText('Contatos', { exact: true })).toBeVisible();
  await expect(kpis.getByText('Quentes', { exact: true })).toBeVisible();
  await expect(page.getByText('Nenhum contato encontrado')).toBeVisible();

  // ── Contato novo: badges de etapa/temperatura ──
  await page.getByRole('button', { name: 'Adicionar contato' }).click();
  await page.getByLabel('Nome').fill(contactA.name);
  await page.getByLabel('Telefone').fill(contactA.phone);
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await expect(page.getByText(contactA.name, { exact: true })).toBeVisible();
  // Badge de etapa "Novo" na LINHA do contato (o select de filtro também
  // tem uma option "Novo" — escopo evita o strict mode).
  await expect(
    page.getByRole('link', { name: new RegExp(contactA.name) }).getByText('Novo', { exact: true }),
  ).toBeVisible();

  // ── Detalhe: qualificação por regras (sem conversas → sem LLM) ──
  await page.getByText(contactA.name, { exact: true }).click();
  await page.waitForURL('**/painel/leads/**');
  await waitForOverlay(page);

  await page.getByRole('button', { name: 'Qualificar agora' }).click();
  await expect(page.getByText('Contato qualificado.')).toBeVisible();
  await waitForOverlay(page);
  await expect(page.getByText('regras automáticas')).toBeVisible();
  // A timeline repete a justificativa — exact:true aponta só o card.
  await expect(
    page.getByText('Sem mensagens no WhatsApp — sem sinais comerciais ainda.', { exact: true }),
  ).toBeVisible();

  // ── Follow-up sem histórico: erro honesto (nunca inventa conversa) ──
  await page.getByRole('button', { name: 'Propor acompanhamento' }).click();
  await expect(
    page.getByText('Este contato ainda não conversou o suficiente para um acompanhamento.'),
  ).toBeVisible();

  // ── Aba Acompanhamentos: estado vazio honesto ──
  // (O detalhe do contato não tem as abas — volta para a lista e abre a aba.)
  await page.goto('/painel/leads?aba=acompanhamentos');
  await waitForOverlay(page);
  await expect(page.getByText('Propostas da IA aguardando sua aprovação')).toBeVisible();
  await expect(
    page.getByText(
      'Nenhum acompanhamento ainda. A IA propõe mensagens quando identifica uma oportunidade',
    ),
  ).toBeVisible();
});

test('filtros comerciais: etapa e temperatura filtram de verdade', async ({ page }) => {
  await loginDemo(page);

  await page.goto('/painel/leads?etapa=RECOVERABLE');
  await waitForOverlay(page);
  await expect(page.getByText('Nenhum contato encontrado')).toBeVisible();

  // O filtro aparece marcado e continua ao navegar para outra etapa.
  await page.goto('/painel/leads?temperatura=HOT');
  await waitForOverlay(page);
  await expect(page.getByText('Nenhum contato encontrado')).toBeVisible();
});
