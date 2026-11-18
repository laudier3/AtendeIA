import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E das campanhas de WhatsApp (Fase 9) contra o banco REAL: biblioteca
 * de sites (fixture local servida por /api/e2e/fixtures/site — exige o
 * servidor com E2E_FIXTURES=1 e SITE_FETCH_ALLOWED_HOSTS=127.0.0.1,localhost),
 * seleção de contatos em Leads, agendamento em Brasília, relatório e
 * cancelamento. NUNCA espera envio real: o worker não roda no servidor
 * e2e, os jobs ficam parados no Redis e o relatório mostra Pendentes
 * (o envio é coberto pela suíte de integração).
 *
 * Roda no tenant dedicado `campanhas-e2e` (seed): o spec cria contatos/
 * campanhas/sites REAIS e o resíduo quebraria os specs que assumem a demo
 * vazia (dashboard "0 contatos", email "Nenhuma campanha enviada") — com
 * tenant próprio os workers podem rodar specs em paralelo sem corrida.
 *
 * O tenant é STARTER (cota 1/mês unificada): o fluxo agenda → cancela →
 * agenda → cancela, deixando a cota zerada para a próxima execução.
 * Campanhas, sites e rate limits do tenant são limpos no início de cada
 * teste (retry incluso).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36);
const DEMO_EMAIL = 'owner@campanhas-e2e.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';
const FIXTURE_URL = 'http://127.0.0.1:3100/api/e2e/fixtures/site';

const stamp = String(Date.now()).slice(-7);
const contactA = { name: `E2E Campanha A ${runId}`, phone: `+55119${stamp}1` };
const contactB = { name: `E2E Campanha B ${runId}`, phone: `+55119${stamp}2` };

const history = (page: Page) => page.locator('section[aria-label="Histórico de campanhas"]');
const rowSel = 'div.flex.flex-wrap.items-center.gap-3';

/** O template.tsx cobre a página com um overlay z-[999] a cada navegação
 * (~700ms). Espera ele ficar inerte antes de interagir — sem isso o
 * Playwright repete "intercepts pointer events" até o timeout. */
async function waitForOverlay(page: Page): Promise<void> {
  await expect(page.locator('div.z-\\[999\\]')).toHaveClass(/pointer-events-none/, {
    timeout: 15_000,
  });
}

test.beforeEach(async ({ page }) => {
  // Modal LGPD (z-50) cobriria form/botões num context novo.
  await acceptCookieConsent(page);

  // Estado limpo POR TESTE (retry incluso): rate limits zerados (a chave
  // de análise de site não usa o prefixo `ratelimit:`) e campanhas/sites/
  // contatos de execuções anteriores apagados — a cota STARTER (1/mês) e
  // o limite de 5 campanhas/hora esconderiam o agendamento.
  const url = process.env.REDIS_URL;
  if (url) {
    const redis = new Redis(url, { maxRetriesPerRequest: 1 });
    const keys = [
      ...(await redis.keys('ratelimit:*')),
      ...(await redis.keys('site-analyze:*')),
      ...(await redis.keys('link-preview:*')),
    ];
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  }
  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'campanhas-e2e' } });
  if (tenant) {
    await prisma.contact.deleteMany({
      where: { tenantId: tenant.id, name: { startsWith: 'E2E Campanha' } },
    });
    await prisma.site.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.campaign.deleteMany({ where: { tenantId: tenant.id } });
  }
  await prisma.$disconnect();
});

/** Login do usuário demo (seed) e aterrissagem no painel. */
async function loginDemo(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
  await waitForOverlay(page);
}

/** Cria um contato manual (dialog de Leads) e espera a linha aparecer. */
async function addContact(page: Page, contact: { name: string; phone: string }): Promise<void> {
  await page.getByRole('button', { name: 'Adicionar contato' }).click();
  await page.getByLabel('Nome').fill(contact.name);
  await page.getByLabel('Telefone').fill(contact.phone);
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await expect(page.getByText(contact.name, { exact: true })).toBeVisible();
  // O dialog PRECISA fechar: aberto, a Base UI deixa a página inerte e
  // todo getByRole da sequência trava (bug real do latch de sucesso).
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await waitForOverlay(page);
}

/** Seleciona os 2 contatos do teste e segue a barra até a nova campanha. */
async function selectContactsAndOpenCampaign(page: Page): Promise<void> {
  await waitForOverlay(page);
  await page.getByRole('checkbox', { name: `Selecionar ${contactA.name}` }).check();
  await page.getByRole('checkbox', { name: `Selecionar ${contactB.name}` }).check();
  const bar = page.getByRole('region', { name: 'Seleção de contatos' });
  await expect(bar.getByText('2 contatos selecionados')).toBeVisible();
  await bar.getByRole('link', { name: 'Criar campanha' }).click();
  await page.waitForURL(/\/painel\/campanhas\/nova\?contatos=/);
}

/** Agenda no próximo slot :00/:30 de Brasília (mensagem já preenchida) e
 * submete o formulário. */
async function scheduleAndSubmit(page: Page): Promise<void> {
  // Agora + 10min arredondado para o próximo :00/:30 de Brasília
  // (UTC-3 fixo — o mesmo cálculo do scheduling-core). O arredondamento
  // garante a janela mínima de +5min mesmo com o tempo de submissão.
  const wall = new Date(Date.now() + 10 * 60_000 - 3 * 3_600_000);
  const slot = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()));
  slot.setUTCMinutes(Math.ceil((wall.getUTCHours() * 60 + wall.getUTCMinutes()) / 30) * 30);
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(slot.getUTCHours())}:${pad(slot.getUTCMinutes())}`;
  const date = `${slot.getUTCFullYear()}-${pad(slot.getUTCMonth() + 1)}-${pad(slot.getUTCDate())}`;

  await page.getByLabel('Dia').fill(date);
  await page.getByLabel('Hora (Brasília)').selectOption(time);
  await page.getByRole('checkbox', { name: /Confirmo que os contatos selecionados/ }).check();
  await page.getByRole('button', { name: 'Agendar campanha' }).click();
  await page.waitForURL('**/painel/campanhas');
}

/** Preenche mensagem/agendamento/consentimento e agenda a campanha. */
async function fillAndSchedule(page: Page, message: string): Promise<void> {
  await waitForOverlay(page);
  await page.getByLabel('Texto adicional').fill(message);
  await scheduleAndSubmit(page);
}

test('biblioteca de sites + campanha agendada + relatório + cancelamento', async ({ page }) => {
  test.setTimeout(180_000);
  await loginDemo(page);

  // ── Biblioteca de sites (aba Sites de Leads) — fixture ecommerce ──
  await page.getByRole('link', { name: 'Inteligência Comercial' }).click();
  await page.waitForURL('**/painel/leads');
  await waitForOverlay(page);
  await page.getByRole('link', { name: 'Sites', exact: true }).click();
  await page.waitForURL('**/painel/leads?aba=sites');
  await waitForOverlay(page);
  await expect(page.getByText('Nenhum site cadastrado')).toBeVisible();

  await page.getByRole('button', { name: 'Adicionar site' }).click();
  await page.getByLabel('URL do site').fill(FIXTURE_URL);
  await page.getByRole('button', { name: 'Analisar' }).click();
  // 1ª chamada compila a rota no dev (cheerio + guard SSRF) — generoso.
  await expect(page.getByText('Produtos encontrados')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('radio')).toHaveCount(2);
  await expect(page.getByLabel('Tênis Runner Pro')).toBeVisible();
  await expect(page.getByLabel('Camiseta Algodão Premium')).toBeVisible();
  await expect(page.getByText('Ecommerce', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Salvar na biblioteca' }).click();
  // Fecha de verdade (dialog aberto = página inerte = getByRole trava).
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Card salvo: oferta escolhida (1º produto do JSON-LD) em destaque —
  // o site guarda os 2 candidatos, com o 1º marcado como escolhido.
  // (exact: o mesmo valor aparece dentro do option do seletor de destaque)
  await expect(page.getByText('+1 ofertas')).toBeVisible();
  await expect(page.getByText('R$ 249,90', { exact: true })).toBeVisible();

  // ── Contatos manuais + seleção via checkboxes ──
  await page.getByRole('link', { name: 'Contatos', exact: true }).click();
  await page.waitForURL('**/painel/leads');
  await waitForOverlay(page);
  await addContact(page, contactA);
  await addContact(page, contactB);
  await selectContactsAndOpenCampaign(page);

  // ── Campanha A: oferta do site + agendamento → "Agendada" ──
  const msgA = `Oferta imperdível ${runId} — só hoje!`;
  await expect(page.getByText(/será enviada para 2 contatos/)).toBeVisible();
  // O seletor lista TODOS os links cadastrados (destaque pré-selecionado).
  await expect(
    page.locator('section[aria-label="Oferta"]').getByText('Tênis Runner Pro'),
  ).toBeVisible();
  await expect(
    page.locator('section[aria-label="Oferta"]').getByText('Produto · 127.0.0.1'),
  ).toHaveCount(2);
  await fillAndSchedule(page, msgA);

  await expect(history(page).getByText('Agendada', { exact: true })).toHaveCount(1);
  const rowA = history(page).locator(rowSel).filter({ hasText: 'Agendada' });
  await expect(rowA.getByText('WhatsApp', { exact: true })).toBeVisible();
  await expect(rowA.getByText(/2 destinatários/)).toBeVisible();

  // ── Relatório de A: pendentes (nunca envia no e2e) e snapshot intacto ──
  await rowA.getByRole('link', { name: 'Relatório' }).click();
  await page.waitForURL(/\/painel\/campanhas\/[0-9a-f-]{36}/);
  await expect(page.getByRole('heading', { name: /Tênis Runner Pro/ })).toBeVisible();
  await expect(page.getByText(/Agendada para \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/)).toBeVisible();
  const counters = page.locator('section[aria-label="Contadores"]');
  await expect(
    counters.locator('div').filter({ hasText: 'Pendentes' }).getByText('2', { exact: true }),
  ).toBeVisible();
  const recipients = page.locator('section[aria-label="Destinatários"]');
  await expect(recipients.getByRole('heading', { name: 'Destinatários (2)' })).toBeVisible();
  await expect(recipients.getByText('Pendente', { exact: true })).toHaveCount(2);
  await expect(recipients.getByText(contactA.name, { exact: true })).toBeVisible();
  await expect(recipients.getByText(contactB.name, { exact: true })).toBeVisible();
  await expect(page.getByText(msgA, { exact: true })).toBeVisible();

  // ── Cancelar A: badge vira "Cancelada" e o botão some ──
  await page.getByRole('link', { name: 'Voltar' }).click();
  await page.waitForURL('**/painel/campanhas');
  await waitForOverlay(page);
  await history(page)
    .locator(rowSel)
    .filter({ hasText: 'Agendada' })
    .getByRole('button', { name: 'Cancelar', exact: true })
    .click();
  await expect(history(page).getByText('Agendada', { exact: true })).toHaveCount(0);
  await expect(history(page).getByText('Cancelada', { exact: true })).toHaveCount(1);
  await expect(history(page).getByRole('button', { name: 'Cancelar', exact: true })).toHaveCount(0);

  // Relatório pós-cancelamento: status honesto + destinatários intactos.
  await history(page)
    .locator(rowSel)
    .filter({ hasText: 'Cancelada' })
    .getByRole('link', { name: 'Relatório' })
    .click();
  await page.waitForURL(/\/painel\/campanhas\/[0-9a-f-]{36}/);
  await expect(page.getByText('Cancelada', { exact: true })).toBeVisible();
  await expect(
    page.locator('section[aria-label="Destinatários"]').getByText('Pendente', { exact: true }),
  ).toHaveCount(2);

  // ── Campanha B: "Sem link" (envia só o texto) e cancela ──
  await page.getByRole('link', { name: 'Voltar' }).click();
  await page.waitForURL('**/painel/campanhas');
  await waitForOverlay(page);
  await page.getByRole('link', { name: 'Inteligência Comercial' }).click();
  await page.waitForURL('**/painel/leads');
  await selectContactsAndOpenCampaign(page);

  // O seletor lista TODOS os links da biblioteca + "Sem link"; sem
  // vínculo a campanha sai só com o texto (snapshot do link nulo).
  const msgB = `Segunda oferta ${runId}.`;
  await page.locator('section[aria-label="Oferta"]').getByLabel('Sem link').check();
  await expect(
    page.locator('section[aria-label="Resumo"]').getByText('sem link (só texto)'),
  ).toBeVisible();

  // Seletor visual de emojis: insere no cursor e o painel continua aberto
  // para vários; a busca filtra por rótulo PT ("coracao" → coração).
  await waitForOverlay(page);
  await page.getByLabel('Texto adicional').fill(msgB);
  await page.getByLabel('Texto adicional').press('End');
  await page.getByRole('button', { name: 'Abrir seletor de emojis' }).click();
  await page.getByRole('button', { name: 'Inserir emoji: fogo' }).click();
  await page.getByLabel('Buscar emoji').fill('coracao');
  await page.getByRole('button', { name: 'Inserir emoji: coração vermelho' }).click();
  await expect(page.getByLabel('Texto adicional')).toHaveValue(`${msgB}🔥❤️`);
  await scheduleAndSubmit(page);

  await expect(history(page).getByText('Agendada', { exact: true })).toHaveCount(1);
  await expect(history(page).getByText('Cancelada', { exact: true })).toHaveCount(1);

  // Relatório de B: sem oferta vinculada → o card de oferta não existe,
  // e o texto (com os emojis do seletor) chega intacto ao banco.
  const rowB = history(page).locator(rowSel).filter({ hasText: 'Agendada' });
  await rowB.getByRole('link', { name: 'Relatório' }).click();
  await page.waitForURL(/\/painel\/campanhas\/[0-9a-f-]{36}/);
  await expect(page.locator('section[aria-label="Oferta da campanha"]')).toHaveCount(0);
  await expect(page.getByText(`${msgB}🔥❤️`, { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Voltar' }).click();
  await page.waitForURL('**/painel/campanhas');
  await waitForOverlay(page);

  await history(page)
    .locator(rowSel)
    .filter({ hasText: 'Agendada' })
    .getByRole('button', { name: 'Cancelar', exact: true })
    .click();
  await expect(history(page).getByText('Agendada', { exact: true })).toHaveCount(0);
  await expect(history(page).getByText('Cancelada', { exact: true })).toHaveCount(2);

  // ── Campanha C: troca o link no seletor e edita a agendada ──
  await page.getByRole('link', { name: 'Inteligência Comercial' }).click();
  await page.waitForURL('**/painel/leads');
  await selectContactsAndOpenCampaign(page);

  // Troca o destaque pré-selecionado (Tênis) pela Camiseta.
  const msgC = `Terceira oferta ${runId}.`;
  await page.locator('section[aria-label="Oferta"]').getByLabel('Camiseta Algodão Premium').check();
  await expect(
    page.locator('section[aria-label="Resumo"]').getByText('🔗 Camiseta Algodão Premium'),
  ).toBeVisible();
  await fillAndSchedule(page, msgC);

  await expect(history(page).getByText('Agendada', { exact: true })).toHaveCount(1);
  const rowC = history(page).locator(rowSel).filter({ hasText: 'Agendada' });

  // Relatório de C: snapshot do link escolhido no seletor.
  await rowC.getByRole('link', { name: 'Relatório' }).click();
  await page.waitForURL(/\/painel\/campanhas\/[0-9a-f-]{36}/);
  await expect(page.getByRole('heading', { name: /Camiseta Algodão Premium/ })).toBeVisible();
  await page.getByRole('link', { name: 'Voltar' }).click();
  await page.waitForURL('**/painel/campanhas');
  await waitForOverlay(page);

  // Editar C: troca a mensagem e remove o link — snapshot reescrito.
  await history(page)
    .locator(rowSel)
    .filter({ hasText: 'Agendada' })
    .getByRole('link', { name: 'Editar' })
    .click();
  await page.waitForURL(/\/painel\/campanhas\/[0-9a-f-]{36}\/editar/);
  await waitForOverlay(page);
  const msgC2 = `Terceira oferta editada ${runId}.`;
  await page.locator('section[aria-label="Link"]').getByLabel('Sem link').check();
  await page.getByLabel('Texto adicional').fill(msgC2);
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await page.waitForURL('**/painel/campanhas');
  await waitForOverlay(page);
  await expect(history(page).getByText('Agendada', { exact: true })).toHaveCount(1);

  // Relatório pós-edição: sem oferta e com a mensagem nova.
  await history(page)
    .locator(rowSel)
    .filter({ hasText: 'Agendada' })
    .getByRole('link', { name: 'Relatório' })
    .click();
  await page.waitForURL(/\/painel\/campanhas\/[0-9a-f-]{36}/);
  await expect(page.locator('section[aria-label="Oferta da campanha"]')).toHaveCount(0);
  await expect(page.getByText(msgC2, { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Voltar' }).click();
  await page.waitForURL('**/painel/campanhas');
  await waitForOverlay(page);

  await history(page)
    .locator(rowSel)
    .filter({ hasText: 'Agendada' })
    .getByRole('button', { name: 'Cancelar', exact: true })
    .click();
  await expect(history(page).getByText('Agendada', { exact: true })).toHaveCount(0);
  await expect(history(page).getByText('Cancelada', { exact: true })).toHaveCount(3);
  // Cota unificada do Starter de volta a zero (próxima execução limpa).
  await expect(page.getByText(/0 de 1 campanha\(s\) usada\(s\) este mês/)).toBeVisible();

  // ── Biblioteca: excluir o site da fixture (exercita o delete) ──
  await page.goto('/painel/leads?aba=sites');
  await waitForOverlay(page);
  await expect(page.getByText('+1 ofertas')).toBeVisible();
  await page.getByRole('button', { name: 'Excluir', exact: true }).click();
  await expect(page.getByText('Nenhum site cadastrado')).toBeVisible();
});

test('prévia automática de link na mensagem (OG da fixture, sem sair do form)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginDemo(page);

  await page.getByRole('link', { name: 'Inteligência Comercial' }).click();
  await page.waitForURL('**/painel/leads');
  await waitForOverlay(page);
  await addContact(page, contactA);
  await addContact(page, contactB);
  await selectContactsAndOpenCampaign(page);
  await waitForOverlay(page);

  // Sem URL no texto: nenhum card de prévia (o detector fica inerte).
  const card = page.locator('[aria-label="Prévia automática do link — mensagem do WhatsApp"]');
  await expect(card).toHaveCount(0);

  // URL da fixture no texto → prévia buscada NO SERVIDOR (guard SSRF +
  // allowlist local), com debounce; o OG da fixture é o do tênis.
  await page.getByLabel('Texto adicional').fill(`Confira ${FIXTURE_URL} hoje!`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText('Tênis Runner Pro', { exact: true })).toBeVisible();
  await expect(card.getByText(FIXTURE_URL)).toBeVisible();

  // A prévia é informativa: o campo continua editável e, sem URL no
  // texto, o card some sozinho.
  await page.getByLabel('Texto adicional').fill('Agora sem link nenhum.');
  await expect(card).toHaveCount(0);
});
