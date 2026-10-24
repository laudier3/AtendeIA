import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E do MÓDULO de agenda profissional contra o banco REAL: o spec
 * cadastra um profissional no painel (subaba Profissionais), define a
 * grade própria dele, cria e remove um bloqueio, prova que o bloqueio
 * impede o agendamento manual (regra de backend refletida no formulário
 * do calendário), agenda pelo calendário, vê o agendamento na tabela
 * (subaba Agendamentos), cancela com histórico e desativa/reativa o
 * profissional. NUNCA espera WhatsApp: a IA não é exercitada aqui
 * (coberta pela suíte de integração).
 *
 * Roda no tenant dedicado `agenda-e2e` (seed, STARTER com assinatura
 * ativa — o cadastro exige assinatura): o resíduo não contamina os specs
 * que assumem a demo vazia. Profissionais/serviços/agendamentos do tenant
 * são limpos no início de cada teste (retry incluso).
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const runId = Date.now().toString(36).slice(-6);
const DEMO_EMAIL = 'owner@agenda-e2e.smartatende.local';
const DEMO_PASSWORD = 'Demo1234';

const serviceName = `E2E Consulta ${runId}`;
const professionalName = `E2E Dra. Ana ${runId}`;

/** Próxima segunda-feira ESTRITAMENTE futura (Brasília) — o agendamento
 * exige data futura e a grade criada no teste cobre segunda 08:00–18:00. */
function nextMondayBr(): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date()); // en-CA → YYYY-MM-DD
  const [year, month, day] = today.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  const weekday = date.getUTCDay(); // 0 = domingo
  const delta = (1 - weekday + 7) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/** O template.tsx cobre a página com um overlay z-[999] a cada navegação
 * (~700ms). Espera ele ficar inerte antes de interagir. */
async function waitForOverlay(page: Page): Promise<void> {
  await expect(page.locator('div.z-\\[999\\]')).toHaveClass(/pointer-events-none/, {
    timeout: 15_000,
  });
}

test.beforeEach(async ({ page }) => {
  await acceptCookieConsent(page);

  // Estado limpo POR TESTE (retry incluso): agendamentos primeiro (o FK
  // do profissional é SET NULL — linhas órfãs ocupariam o slot geral),
  // depois profissionais (cascade limpa grades e bloqueios) e serviços.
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
  }
  await prisma.$disconnect();
});

async function login(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(DEMO_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/painel');
}

test('profissional: cadastro, grade, bloqueio, agendamento manual e desativação', async ({
  page,
}) => {
  // Fluxo longo que visita 7 rotas distintas — contra o `next dev` (compila
  // sob demanda) os primeiros acessos de cada rota custam segundos extras.
  test.setTimeout(120_000);
  await login(page);
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);

  // ── Cadastro ────────────────────────────────────────────────────
  await page.getByRole('button', { name: 'Novo profissional' }).click();
  await page.getByLabel('Nome').fill(professionalName);
  await page.getByLabel('Cargo (opcional)').fill('Dentista');
  // Vínculo de procedimento pelo seletor do catálogo (spec de evolução:
  // o form não usa mais checkbox — busca + clique no item).
  await page.getByPlaceholder('Buscar serviço ou procedimento…').fill(serviceName);
  await page.getByRole('button', { name: serviceName }).click();
  await page.getByRole('button', { name: 'Cadastrar profissional' }).click();
  await expect(page.getByText('Profissional cadastrado.')).toBeVisible();

  const card = page.locator('li', { hasText: professionalName });
  await expect(card.getByText(serviceName)).toBeVisible();
  await expect(card.getByText(/Dentista/)).toBeVisible();

  // ── Grade própria (segunda 08:00–18:00, default da linha) ───────
  await card.getByRole('button', { name: 'Grade' }).click();
  await card.getByRole('button', { name: 'Adicionar janela em Segunda-feira' }).click();
  await card.getByRole('button', { name: 'Salvar grade do profissional' }).click();
  await expect(page.getByText('Grade do profissional salva.')).toBeVisible();

  // ── Bloqueio de dia inteiro impede o agendamento (regra de backend) ──
  const monday = nextMondayBr();
  await card.getByRole('button', { name: 'Bloqueios' }).click();
  await card.getByLabel('Data').fill(monday);
  await card.getByLabel('Motivo (opcional)').fill('Férias E2E');
  await page.getByRole('button', { name: 'Adicionar bloqueio' }).click();
  await expect(page.getByText('Bloqueio salvo.')).toBeVisible();
  await expect(page.getByText('Férias E2E')).toBeVisible();

  // Agendamento manual na data bloqueada: o formulário do calendário
  // busca os horários do backend (grade + bloqueios) e fica VAZIO — o
  // select só oferece o placeholder. É a regra de backend refletida na
  // hora, sem fill manual. A ação rápida ?novo=1 da visão geral abre o
  // formulário já no primeiro render.
  await page.goto('/painel/agenda/calendario?novo=1');
  await waitForOverlay(page);
  await expect(page.getByRole('dialog')).toBeVisible();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Data', { exact: true }).fill(monday);
  await expect(dialog.getByLabel('Horário')).toBeEnabled();
  await expect(dialog.getByLabel('Horário').locator('option')).toHaveCount(1);
  await expect(dialog.getByLabel('Horário').locator('option')).toHaveText(
    'Nenhum horário livre nesta data',
  );
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  // Remove o bloqueio e agenda de verdade pelo botão do calendário.
  // (Nova navegação fecha os painéis do card — reabre o de Bloqueios.)
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);
  await card.getByRole('button', { name: 'Bloqueios' }).click();
  await card.getByRole('button', { name: `Remover bloqueio de ${monday}` }).click();
  await expect(page.getByText('Bloqueio removido.')).toBeVisible();

  await page.goto('/painel/agenda/calendario');
  await waitForOverlay(page);
  await page.getByRole('button', { name: 'Novo agendamento', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const booking = page.getByRole('dialog');
  await booking.getByLabel('Data', { exact: true }).fill(monday);
  await expect(booking.getByLabel('Horário')).toBeEnabled();
  await booking.getByLabel('Horário').selectOption('09:00');
  // Vínculo hora→funcionário: com UM profissional livre na hora, o select
  // é preenchido automaticamente — aqui garantimos o vínculo explícito.
  // O label embrulha o select e o texto vira "Profissional — <nomes>"
  // (option entra no textContent do label) — nome de campo é estável.
  await booking.locator('select[name="professionalId"]').selectOption({ label: professionalName });
  await booking.getByRole('button', { name: 'Novo cliente' }).click();
  await booking.getByPlaceholder('Nome do cliente').fill('Paciente E2E');
  await booking.getByRole('button', { name: 'Agendar' }).click();
  // Sucesso fecha o formulário (o agendamento revalidado no servidor).
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 15_000 });

  // ── A tabela de agendamentos mostra o que o formulário criou ────
  await page.goto('/painel/agenda/agendamentos');
  await waitForOverlay(page);
  const row = page.locator('tr', { hasText: 'Paciente E2E' });
  await expect(row).toBeVisible();
  await expect(row.getByText(professionalName)).toBeVisible();
  await expect(row.getByText('09:00')).toBeVisible(); // hora do atendimento

  // ── Cancelar via painel de detalhe: linha fica Cancelado (suave) ──
  await row.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const detail = page.getByRole('dialog');
  // Primeiro acesso compila a rota [id] no dev (~6s) — timeout folgado.
  await expect(detail.getByText('Paciente E2E')).toBeVisible({ timeout: 15_000 });
  await detail.getByRole('button', { name: 'Cancelar agendamento' }).click();
  await detail.getByRole('button', { name: 'Confirmar cancelamento' }).click();
  await expect(row.getByText('Cancelado')).toBeVisible({ timeout: 15_000 });

  // ── Desativar pausa novos agendamentos; reativar volta ──────────
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);
  await card.getByRole('button', { name: 'Desativar' }).click();
  await expect(card.getByText('Inativo')).toBeVisible();
  await card.getByRole('button', { name: 'Ativar' }).click();
  await expect(card.getByText('Inativo')).toBeHidden();
});
