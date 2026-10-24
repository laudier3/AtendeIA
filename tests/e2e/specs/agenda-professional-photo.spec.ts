import { rm } from 'node:fs/promises';
import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { Redis } from 'ioredis';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E da FOTO DO PROFISSIONAL (link ou upload) contra o banco REAL:
 * validação de link (formato + página HTML + prova real no navegador),
 * prévia, persistência após reload, upload com storage interno e
 * substituição, remoção → iniciais, erros de tamanho/formato/faixa de
 * rede (client E backend), dados do profissional preservados durante
 * troca de foto, e a foto exibida no seletor de agendamento, na tabela
 * e no calendário. Inclui uma rodada em viewport MOBILE.
 *
 * Roda no tenant dedicado `agenda-e2e` (mesmo isolamento do agenda.spec):
 * limpa profissionais/serviços/agendamentos e o diretório de uploads do
 * tenant no início de cada teste. O fixture de imagem é a rota
 * /api/e2e/fixtures/photo (ativada por E2E_FIXTURES=1 no webServer).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36).slice(-6);
const DEMO_EMAIL = 'owner@agenda-e2e.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

const serviceName = `E2E Consulta ${runId}`;
const linkName = `E2E Foto Link ${runId}`;
const uploadName = `E2E Foto Upload ${runId}`;

const FIXTURE_PHOTO = 'http://localhost:3100/api/e2e/fixtures/photo';

/** Mesmo PNG 1x1 dos fixtures (70 bytes) — válido de verdade (magic bytes). */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const pngBuffer = () => Buffer.from(PNG_BASE64, 'base64');

/** Próxima segunda-feira ESTRITAMENTE futura (Brasília). */
function nextMondayBr(): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const [year, month, day] = today.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  const weekday = date.getUTCDay();
  const delta = (1 - weekday + 7) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/** O template.tsx cobre a página com um overlay z-[999] a cada navegação. */
async function waitForOverlay(page: Page): Promise<void> {
  await expect(page.locator('div.z-\\[999\\]')).toHaveClass(/pointer-events-none/, {
    timeout: 15_000,
  });
}

async function login(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

test.beforeAll(async () => {
  // O limite de uploads é 20/h POR TENANT e persiste entre execuções —
  // zera os contadores (mesmo padrão do auth.spec) para rodadas repetidas
  // no mesmo dia não se auto-bloquearem.
  const url = process.env.REDIS_URL;
  if (url) {
    const redis = new Redis(url, { maxRetriesPerRequest: 1 });
    const keys = await redis.keys('ratelimit:*');
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  }
});

test.beforeEach(async ({ page }) => {
  await acceptCookieConsent(page);

  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'agenda-e2e' } });
  if (tenant) {
    await prisma.appointment.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.professional.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.service.deleteMany({
      where: { tenantId: tenant.id, name: { startsWith: 'E2E Consulta' } },
    });
    await prisma.service.create({
      data: { tenantId: tenant.id, name: serviceName, sortOrder: 1 },
    });
    // Órfãos de uploads de runs anteriores não podem sujar os asserts
    // (o diretório por tenant é recriado sob demanda pelo storage).
    await rm(path.join(__dirname, '../../../apps/web/public/uploads/professionals', tenant.id), {
      recursive: true,
      force: true,
    });
  }
  await prisma.$disconnect();
});

test('foto por LINK: validação, página HTML, prévia, persistência e remoção', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);

  await page.getByRole('button', { name: 'Novo profissional' }).click();
  // O card de cada profissional tem formulário próprio (ativar/desativar)
  // — o form de dados é o único com input[name="name"].
  const createForm = page.locator('form:has(input[name="name"])');
  await createForm.getByLabel('Nome').fill(linkName);
  // Vínculo de procedimento: o form da evolução não usa mais checkbox —
  // busca no seletor do catálogo e clica no item.
  await createForm.getByPlaceholder('Buscar serviço ou procedimento…').fill(serviceName);
  await createForm.getByRole('button', { name: serviceName }).click();
  await expect(createForm.getByText(serviceName).first()).toBeVisible();

  // URL com formato inválido → erro de validação (sem prévia).
  await createForm.getByLabel('Link da imagem (https)').fill('não-é-url');
  await expect(createForm.getByText(/Link inválido/)).toBeVisible();

  // Página HTML (mesmo hospedada em localhost) → mensagem orientando
  // para link direto ou upload.
  await createForm.getByLabel('Link da imagem (https)').fill('http://localhost:3100/pagina.html');
  await expect(createForm.getByText(/parece ser uma página, não uma imagem/)).toBeVisible();

  // Link direto REAL (fixture PNG) → o navegador prova que carrega.
  await createForm.getByLabel('Link da imagem (https)').fill(FIXTURE_PHOTO);
  await expect(createForm.getByText(/Prévia carregada/)).toBeVisible();

  await createForm.getByRole('button', { name: 'Cadastrar profissional' }).click();
  await expect(page.getByText('Profissional cadastrado.')).toBeVisible();

  const card = page.locator('li', { hasText: linkName });
  const cardImg = card.locator(`img[src="${FIXTURE_PHOTO}"]`);
  await expect(cardImg).toBeVisible();
  await expect(card.getByText(serviceName)).toBeVisible();

  // Persistência: reload mantém a foto no cartão e o link no formulário.
  await page.reload();
  await waitForOverlay(page);
  const cardReloaded = page.locator('li', { hasText: linkName });
  await expect(cardReloaded.locator(`img[src="${FIXTURE_PHOTO}"]`)).toBeVisible();
  await cardReloaded.getByRole('button', { name: 'Editar' }).click();
  const editForm = cardReloaded.locator('form:has(input[name="name"])');
  await expect(editForm.getByLabel('Link da imagem (https)')).toHaveValue(FIXTURE_PHOTO);
  await expect(editForm.getByText('Link definido')).toBeVisible();

  // Remover foto → iniciais (sem <img>); nome e serviço preservados.
  // (Sucesso no edit FECHA o painel — o banner não fica visível.)
  await editForm.getByRole('button', { name: 'Remover foto' }).click();
  await editForm.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByRole('heading', { name: `Editar ${linkName}` })).toBeHidden();
  const cardAfter = page.locator('li', { hasText: linkName });
  await expect(cardAfter.locator('img')).toHaveCount(0);
  await expect(cardAfter.getByText(serviceName)).toBeVisible();
});

test('foto por UPLOAD: envio, persistência, substituição e dados preservados', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);

  await page.getByRole('button', { name: 'Novo profissional' }).click();
  const createForm = page.locator('form:has(input[name="name"])');
  await createForm.getByLabel('Nome').fill(uploadName);
  await createForm.getByLabel('Cargo (opcional)').fill('Ortodontista');
  // Vínculo de procedimento via seletor do catálogo (o form da evolução
  // não usa mais checkbox).
  await createForm.getByPlaceholder('Buscar serviço ou procedimento…').fill(serviceName);
  await createForm.getByRole('button', { name: serviceName }).click();
  await expect(createForm.getByText(serviceName).first()).toBeVisible();

  // Aba upload: escolher → prévia → enviar → imagem salva no storage.
  await createForm.getByRole('tab', { name: 'Enviar imagem do dispositivo' }).click();
  await createForm.locator('input[type="file"]').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: pngBuffer(),
  });
  await expect(createForm.getByAltText('Imagem selecionada')).toBeVisible();
  await expect(createForm.getByText('avatar.png')).toBeVisible();
  await createForm.getByRole('button', { name: 'Enviar imagem' }).click();
  await expect(createForm.getByText('Imagem enviada')).toBeVisible();

  await createForm.getByRole('button', { name: 'Cadastrar profissional' }).click();
  await expect(page.getByText('Profissional cadastrado.')).toBeVisible();

  const UPLOAD_SRC = /\/uploads\/professionals\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.png/;
  const card = page.locator('li', { hasText: uploadName });
  const firstImg = card.locator('img');
  await expect(firstImg).toBeVisible();
  await expect(firstImg).toHaveAttribute('src', UPLOAD_SRC);
  const firstSrc = await firstImg.getAttribute('src');

  // Persistência: reload mantém a imagem do storage.
  await page.reload();
  await waitForOverlay(page);
  const cardReloaded = page.locator('li', { hasText: uploadName });
  await expect(cardReloaded.locator('img')).toHaveAttribute('src', firstSrc!);

  // Substituição: novo upload gera OUTRA imagem (nome UUID novo).
  await cardReloaded.getByRole('button', { name: 'Editar' }).click();
  const editForm = cardReloaded.locator('form:has(input[name="name"])');
  await editForm.getByRole('button', { name: 'Substituir imagem' }).click();
  await editForm.locator('input[type="file"]').setInputFiles({
    name: 'nova.png',
    mimeType: 'image/png',
    buffer: pngBuffer(),
  });
  await editForm.getByRole('button', { name: 'Enviar imagem' }).click();
  await expect(editForm.getByText('Imagem enviada')).toBeVisible();
  await editForm.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByRole('heading', { name: `Editar ${uploadName}` })).toBeHidden();
  const replacedImg = page.locator('li', { hasText: uploadName }).locator('img');
  await expect(replacedImg).toHaveAttribute('src', UPLOAD_SRC);
  expect(await replacedImg.getAttribute('src')).not.toBe(firstSrc);

  // Remover foto → iniciais; NOME/CARGO/SERVIÇO intactos (troca de foto
  // não pode apagar dados do profissional).
  await page.locator('li', { hasText: uploadName }).getByRole('button', { name: 'Editar' }).click();
  const editForm2 = page
    .locator('li', { hasText: uploadName })
    .locator('form:has(input[name="name"])');
  await editForm2.getByRole('button', { name: 'Remover foto' }).click();
  await editForm2.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByRole('heading', { name: `Editar ${uploadName}` })).toBeHidden();
  const cardAfter = page.locator('li', { hasText: uploadName });
  await expect(cardAfter.locator('img')).toHaveCount(0);
  await expect(cardAfter.getByText('Ortodontista')).toBeVisible();
  await expect(cardAfter.getByText(serviceName)).toBeVisible();
});

test('foto por UPLOAD em MOBILE: prévia, envio e persistência', async ({ page }) => {
  test.setTimeout(120_000);
  test.info().annotations.push({ type: 'viewport', description: '390x844 (iPhone)' });
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);

  await page.getByRole('button', { name: 'Novo profissional' }).click();
  const createForm = page.locator('form:has(input[name="name"])');
  await createForm.getByLabel('Nome').fill(uploadName);
  await createForm.getByRole('tab', { name: 'Enviar imagem do dispositivo' }).click();
  await createForm.locator('input[type="file"]').setInputFiles({
    name: 'foto-mobile.png',
    mimeType: 'image/png',
    buffer: pngBuffer(),
  });
  await expect(createForm.getByAltText('Imagem selecionada')).toBeVisible();
  await createForm.getByRole('button', { name: 'Enviar imagem' }).click();
  await expect(createForm.getByText('Imagem enviada')).toBeVisible();
  await createForm.getByRole('button', { name: 'Cadastrar profissional' }).click();
  await expect(page.getByText('Profissional cadastrado.')).toBeVisible();

  await page.reload();
  await waitForOverlay(page);
  await expect(page.locator('li', { hasText: uploadName }).locator('img')).toHaveAttribute(
    'src',
    /\/uploads\/professionals\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.png/,
  );
});

test('foto por UPLOAD: erros de tamanho/GIF no client E no backend, e falha de rede', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);

  // ── Backend (via API autenticada, sem passar pelo client) ─────────
  // Arquivo acima de 2MB → 413; GIF (magic bytes) → 400; PNG ok → 200 e
  // a URL vira arquivo servível de public/uploads.
  const tooBig = Buffer.concat([pngBuffer(), Buffer.alloc(2 * 1024 * 1024 + 1)]);
  const tooBigRes = await page.request.post('/api/painel/agenda/professionals/photo', {
    multipart: { file: { name: 'grande.png', mimeType: 'image/png', buffer: tooBig } },
  });
  expect(tooBigRes.status()).toBe(413);
  expect(await tooBigRes.json()).toMatchObject({ error: 'A imagem deve ter no máximo 2 MB.' });

  const gifRes = await page.request.post('/api/painel/agenda/professionals/photo', {
    multipart: {
      file: { name: 'animado.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a123456') },
    },
  });
  expect(gifRes.status()).toBe(400);
  expect(((await gifRes.json()) as { error?: string }).error).toMatch(/Formato inválido/);

  const okRes = await page.request.post('/api/painel/agenda/professionals/photo', {
    multipart: { file: { name: 'ok.png', mimeType: 'image/png', buffer: pngBuffer() } },
  });
  expect(okRes.status()).toBe(200);
  const { url } = (await okRes.json()) as { url: string };
  expect(url).toMatch(/^\/uploads\/professionals\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.png$/);
  const served = await page.request.get(url);
  expect(served.status()).toBe(200);
  expect(served.headers()['content-type']).toContain('image/png');

  // ── Client: mensagens de erro claras antes de qualquer envio ──────
  await page.getByRole('button', { name: 'Novo profissional' }).click();
  const createForm = page.locator('form:has(input[name="name"])');
  await createForm.getByLabel('Nome').fill(uploadName);
  await createForm.getByRole('tab', { name: 'Enviar imagem do dispositivo' }).click();

  await createForm.locator('input[type="file"]').setInputFiles({
    name: 'grande.png',
    mimeType: 'image/png',
    buffer: tooBig,
  });
  await expect(createForm.getByText('A imagem deve ter no máximo 2 MB.')).toBeVisible();

  await createForm.locator('input[type="file"]').setInputFiles({
    name: 'animado.gif',
    mimeType: 'image/gif',
    buffer: Buffer.from('GIF89a123456'),
  });
  await expect(createForm.getByText(/GIF não é suportado/)).toBeVisible();

  // ── Falha de rede simulada → erro honesto; depois o envio funciona ─
  await createForm.locator('input[type="file"]').setInputFiles({
    name: 'ok.png',
    mimeType: 'image/png',
    buffer: pngBuffer(),
  });
  await page.route('**/api/painel/agenda/professionals/photo', (route) => route.abort());
  await createForm.getByRole('button', { name: 'Enviar imagem' }).click();
  await expect(
    createForm.getByText(/Não foi possível enviar a imagem\. Verifique a conexão/),
  ).toBeVisible();
  await page.unroute('**/api/painel/agenda/professionals/photo');
  await createForm.getByRole('button', { name: 'Enviar imagem' }).click();
  await expect(createForm.getByText('Imagem enviada')).toBeVisible();
});

test('a foto aparece no seletor de agendamento, na tabela e no calendário', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);

  // Profissional com foto por link + grade própria de segunda-feira.
  await page.getByRole('button', { name: 'Novo profissional' }).click();
  const createForm = page.locator('form:has(input[name="name"])');
  await createForm.getByLabel('Nome').fill(linkName);
  await createForm.getByLabel('Link da imagem (https)').fill(FIXTURE_PHOTO);
  await expect(createForm.getByText(/Prévia carregada/)).toBeVisible();
  await createForm.getByRole('button', { name: 'Cadastrar profissional' }).click();
  await expect(page.getByText('Profissional cadastrado.')).toBeVisible();

  const card = page.locator('li', { hasText: linkName });
  await card.getByRole('button', { name: 'Grade' }).click();
  await card.getByRole('button', { name: 'Adicionar janela em Segunda-feira' }).click();
  await card.getByRole('button', { name: 'Salvar grade do profissional' }).click();
  await expect(page.getByText('Grade do profissional salva.')).toBeVisible();

  // Seletor de profissionais do formulário mostra a foto do escolhido.
  const monday = nextMondayBr();
  await page.goto('/painel/agenda/calendario?novo=1');
  await waitForOverlay(page);
  const booking = page.getByRole('dialog');
  await expect(booking).toBeVisible();
  await expect(booking.locator(`img[src="${FIXTURE_PHOTO}"]`)).toBeVisible();
  await booking.getByLabel('Data', { exact: true }).fill(monday);
  await expect(booking.getByLabel('Horário')).toBeEnabled();
  await booking.getByLabel('Horário').selectOption('09:00');
  await booking.getByRole('button', { name: 'Novo cliente' }).click();
  await booking.getByPlaceholder('Nome do cliente').fill('Paciente Foto E2E');
  await booking.getByRole('button', { name: 'Agendar' }).click();
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 15_000 });

  // Tabela de agendamentos: avatar na coluna Profissional.
  await page.goto('/painel/agenda/agendamentos');
  await waitForOverlay(page);
  const row = page.locator('tr', { hasText: 'Paciente Foto E2E' });
  await expect(row).toBeVisible();
  await expect(row.locator(`img[src="${FIXTURE_PHOTO}"]`)).toBeVisible();

  // Calendário (visão Lista): avatar no evento.
  await page.goto('/painel/agenda/calendario');
  await waitForOverlay(page);
  await page.getByRole('button', { name: 'Lista' }).click();
  const listSection = page.locator('section[aria-label="Lista de agendamentos do período"]');
  await expect(listSection.getByText('Paciente Foto E2E')).toBeVisible();
  await expect(listSection.locator(`img[src="${FIXTURE_PHOTO}"]`)).toBeVisible();
});
