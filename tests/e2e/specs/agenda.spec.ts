import path from 'node:path';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E da agenda com profissionais (Feature 5) contra o banco REAL: o spec
 * cadastra um profissional no painel, define a grade própria dele, cria e
 * remove um bloqueio, prova que bloqueio impede o agendamento manual
 * (regra de backend), agenda, vê o nome do profissional na lista, cancela
 * e desativa/reativa. NUNCA espera WhatsApp: a IA não é exercitada aqui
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
  await login(page);
  await page.goto('/painel/agenda');
  await waitForOverlay(page);

  // ── Cadastro ────────────────────────────────────────────────────
  await page.getByRole('button', { name: 'Novo profissional' }).click();
  await page.getByLabel('Nome').fill(professionalName);
  await page.getByLabel('Cargo (opcional)').fill('Dentista');
  await page.getByRole('checkbox', { name: serviceName }).check();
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

  // Agendamento manual na data bloqueada: a lista de horários vem do
  // backend (grade + bloqueios) e fica VAZIA — o select só oferece o
  // placeholder. É a regra de backend refletida na hora, sem fill manual.
  const bookingSection = page.locator('section[aria-label="Agendar manualmente"]');
  // exact: o placeholder do select de horário ("Escolha a DATA primeiro")
  // contém "data" e casaria o getByLabel solto.
  await bookingSection.getByLabel('Data', { exact: true }).fill(monday);
  await expect(bookingSection.getByLabel('Horário')).toBeEnabled();
  await expect(bookingSection.getByLabel('Horário').locator('option')).toHaveCount(1);
  await expect(bookingSection.getByLabel('Horário').locator('option')).toHaveText(
    'Nenhum horário livre nesta data',
  );

  // Remove o bloqueio e recarrega a lista (a data não mudou — o botão
  // "Atualizar horários" re-dispara o fetch) → agenda de novo com sucesso.
  await card.getByRole('button', { name: `Remover bloqueio de ${monday}` }).click();
  await expect(page.getByText('Bloqueio removido.')).toBeVisible();
  await bookingSection.getByRole('button', { name: 'Atualizar horários' }).click();
  await bookingSection.getByLabel('Horário').selectOption('09:00');
  // Vínculo hora→funcionário: com UM profissional livre na hora, o select
  // de profissional é preenchido automaticamente.
  await expect(bookingSection.getByLabel('Profissional').locator('option:checked')).toHaveText(
    professionalName,
  );
  await bookingSection.getByLabel('Cliente (opcional)').fill('Paciente E2E');
  await bookingSection.getByRole('button', { name: 'Agendar manualmente' }).click();
  await expect(page.getByText(`Agendado para ${monday} às 09:00.`)).toBeVisible();
  await expect(
    page.locator('section[aria-label="Agendamentos"]').getByText(`com ${professionalName}`),
  ).toBeVisible();

  // ── Cancelar libera o horário (linha some) ─────────────────────
  await page.getByRole('button', { name: 'Cancelar agendamento' }).click();
  await expect(
    page.locator('section[aria-label="Agendamentos"]').getByText(`com ${professionalName}`),
  ).toBeHidden();

  // ── Desativar pausa novos agendamentos; reativar volta ──────────
  await card.getByRole('button', { name: 'Desativar' }).click();
  await expect(card.getByText('Inativo')).toBeVisible();
  await card.getByRole('button', { name: 'Ativar' }).click();
  await expect(card.getByText('Inativo')).toBeHidden();
});
