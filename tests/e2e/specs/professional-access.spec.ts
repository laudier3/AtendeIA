import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { config as loadEnvFile } from 'dotenv';
import { expect, test, type Page } from '@playwright/test';

import { acceptCookieConsent } from '../helpers/consent';

/**
 * E2E do ACESSO RESTRITO DO PROFISSIONAL (spec de evolução §6) contra o
 * banco REAL no tenant `agenda-e2e`: o admin convida pelo painel (badge
 * "Convite pendente", reenvio, revogação), o convidado registra por
 * /registrar?convite=TOKEN (hash-only no banco), o papel PROFISSIONAL
 * cai na área individual (nunca no /painel), ids de OUTRO profissional
 * dão 404 (anti-IDOR) e o status do atendimento muda com as flags do
 * acesso; acesso DESATIVADO bloqueia na hora ("Sem acesso ativo").
 */

loadEnvFile({ path: path.resolve(__dirname, '../../../.env') });

const OWNER_EMAIL = 'owner@agenda-e2e.smartatende.local';
const OWNER_PASSWORD = 'Demo1234';
// Conta do profissional com vínculo ATIVO (criada no beforeAll).
const PROF_EMAIL = 'prof-e2e@agenda-e2e.smartatende.local';
const PROF_PASSWORD = 'Demo1234';

const runId = Date.now().toString(36).slice(-6);
// Convite do Dr. Bruno: token CRU determinístico por execução (o banco
// guarda só o hash — o registro resolve pelo hash).
const INVITE_TOKEN = `inv-${randomBytes(24).toString('base64url')}`;
const INVITE_EMAIL = `prof-convidado-${runId}@agenda-e2e.smartatende.local`;
const ADMIN_INVITE_EMAIL = `prof-admin-${runId}@agenda-e2e.smartatende.local`;

const PRO_A = 'E2E Acesso Dra. Ana';
const PRO_B = 'E2E Acesso Dr. Bruno';
const PRO_C = 'E2E Acesso Dra. Carla';
const CLIENT_A = 'E2E Acesso Cliente Ana';
const CLIENT_B = 'E2E Acesso Cliente Bruno';

/** O template.tsx cobre a página com um overlay z-[999] a cada navegação. */
async function waitForOverlay(page: Page): Promise<void> {
  await expect(page.locator('div.z-\\[999\\]')).toHaveClass(/pointer-events-none/, {
    timeout: 15_000,
  });
}

/** 'YYYY-MM-DD' civil de hoje em Brasília (UTC-3 fixo, como o app). */
function brazilToday(): string {
  const shifted = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function login(page: Page, email: string, password: string, expected: RegExp): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL(expected);
}

test.beforeAll(async () => {
  const { prisma, hashPassword } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'agenda-e2e' } });
  if (!tenant) throw new Error('tenant agenda-e2e ausente — rode o seed antes do e2e');

  // Conta do profissional (mesma senha demo do seed) + membership
  // PROFISSIONAL no tenant — o papel vem do banco, nunca da UI.
  const passwordHash = await hashPassword(PROF_PASSWORD);
  const profUser = await prisma.user.upsert({
    where: { email: PROF_EMAIL },
    update: { passwordHash, emailVerifiedAt: new Date() },
    create: { email: PROF_EMAIL, name: 'Prof E2E', passwordHash, emailVerifiedAt: new Date() },
  });
  await prisma.userTenant.upsert({
    where: { userId_tenantId: { userId: profUser.id, tenantId: tenant.id } },
    update: { role: 'PROFESSIONAL' },
    create: { userId: profUser.id, tenantId: tenant.id, role: 'PROFESSIONAL' },
  });
  await prisma.$disconnect();
});

test.beforeEach(async ({ page }) => {
  await acceptCookieConsent(page);

  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'agenda-e2e' } });
  if (tenant) {
    // Limpa SOMENTE o prefixo deste spec (nunca dados de outro spec).
    const existing = await prisma.professional.findMany({
      where: { tenantId: tenant.id, name: { startsWith: 'E2E Acesso' } },
      select: { id: true },
    });
    const ids = existing.map((row) => row.id);
    if (ids.length > 0) {
      await prisma.appointment.deleteMany({
        where: { tenantId: tenant.id, professionalId: { in: ids } },
      });
      await prisma.professionalAccess.deleteMany({
        where: { tenantId: tenant.id, professionalId: { in: ids } },
      });
      await prisma.professional.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.contact.deleteMany({
      where: { tenantId: tenant.id, name: { startsWith: 'E2E Acesso' } },
    });

    const profUser = await prisma.user.findUniqueOrThrow({ where: { email: PROF_EMAIL } });

    const [proA, proB] = await Promise.all([
      prisma.professional.create({ data: { tenantId: tenant.id, name: PRO_A, role: 'Dentista' } }),
      prisma.professional.create({ data: { tenantId: tenant.id, name: PRO_B, role: 'Dentista' } }),
    ]);
    await prisma.professional.create({
      data: { tenantId: tenant.id, name: PRO_C, role: 'Dentista' },
    });

    // Dra. Ana: acesso ATIVO vinculado à conta prof-e2e (todas as flags).
    await prisma.professionalAccess.create({
      data: {
        tenantId: tenant.id,
        professionalId: proA.id,
        email: PROF_EMAIL,
        userId: profUser.id,
        status: 'ACTIVE',
        activatedAt: new Date(),
        canUpdateStatus: true,
        canAddNotes: true,
        canRequestChanges: true,
      },
    });

    // Dr. Bruno: convite INVITED com token conhecido (hash-only no banco).
    await prisma.professionalAccess.create({
      data: {
        tenantId: tenant.id,
        professionalId: proB.id,
        email: INVITE_EMAIL,
        status: 'INVITED',
        inviteTokenHash: createHash('sha256').update(INVITE_TOKEN).digest('hex'),
        inviteExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    // Dra. Carla: SEM acesso — o admin convida pela UI (teste A).

    const today = brazilToday();
    const [contactA, contactB] = await Promise.all([
      prisma.contact.create({
        data: { tenantId: tenant.id, name: CLIENT_A, phone: '5511900000101', type: 'LEAD' },
      }),
      prisma.contact.create({
        data: { tenantId: tenant.id, name: CLIENT_B, phone: '5511900000102', type: 'LEAD' },
      }),
    ]);
    await prisma.appointment.create({
      data: {
        tenantId: tenant.id,
        professionalId: proA.id,
        contactId: contactA.id,
        date: today,
        startMinutes: 540,
        status: 'CONFIRMED',
      },
    });
    await prisma.appointment.create({
      data: {
        tenantId: tenant.id,
        professionalId: proB.id,
        contactId: contactB.id,
        date: today,
        startMinutes: 600,
        status: 'CONFIRMED',
      },
    });
  }
  await prisma.$disconnect();
});

test('admin convida pelo painel, reenvia e revoga o acesso', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, OWNER_EMAIL, OWNER_PASSWORD, /painel/);
  await page.goto('/painel/agenda/profissionais');
  await waitForOverlay(page);

  const card = page.locator('li', { hasText: PRO_C });
  await expect(card.getByText(PRO_C)).toBeVisible();
  await card.getByRole('button', { name: 'Acesso', exact: true }).click();
  await expect(page.getByText(`Acesso de ${PRO_C}`)).toBeVisible();

  // E-mail novo → convite de 7 dias; badge muda na hora (revalidate).
  await page.getByPlaceholder('profissional@email.com').fill(ADMIN_INVITE_EMAIL);
  await page.getByRole('button', { name: 'Convidar / Vincular' }).click();
  await expect(page.getByText('Convite pendente')).toBeVisible({ timeout: 15_000 });

  await page.getByRole('button', { name: 'Reenviar convite' }).click();
  await expect(page.getByText('Convite pendente')).toBeVisible();

  // Revogar apaga o acesso — o painel volta ao estado "sem acesso".
  await page.getByRole('button', { name: 'Revogar acesso' }).click();
  await expect(page.getByText('Convite pendente')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Convidar / Vincular' })).toBeVisible();
});

test('convidado registra pelo token e entra na área do profissional', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`/registrar?convite=${INVITE_TOKEN}`);
  await waitForOverlay(page);
  await expect(page.getByText('Ative seu acesso profissional')).toBeVisible();
  await expect(page.getByText(PRO_B)).toBeVisible();

  await page.getByLabel('Seu nome').fill('Bruno Convidado');
  await page.getByLabel('Senha', { exact: true }).fill(PROF_PASSWORD);
  await page.getByRole('button', { name: 'Criar conta e entrar' }).click();
  await page.waitForURL('**/profissional');

  await expect(page.getByRole('heading', { name: 'Hoje' })).toBeVisible();
  await expect(page.getByText('Agenda do dia')).toBeVisible();
  await expect(page.getByText(CLIENT_B)).toBeVisible();
});

test('profissional logado: área própria, 404 de outro id e status do atendimento', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'agenda-e2e' } });
  const proB = await prisma.professional.findUniqueOrThrow({
    where: { tenantId_name: { tenantId: tenant.id, name: PRO_B } },
  });
  const otherAppt = await prisma.appointment.findFirstOrThrow({
    where: { tenantId: tenant.id, professionalId: proB.id },
  });
  await prisma.$disconnect();

  // Login redireciona o papel PROFISSIONAL para a área individual.
  await login(page, PROF_EMAIL, PROF_PASSWORD, /profissional/);
  await expect(page.getByRole('heading', { name: 'Hoje' })).toBeVisible();
  await expect(page.getByText(CLIENT_A)).toBeVisible();

  // /painel devolve o profissional para a área individual — o layout
  // revalida o papel a cada request (esconder menu nunca é segurança).
  await page.goto('/painel');
  await page.waitForURL('**/profissional');
  await expect(page.getByRole('heading', { name: 'Hoje' })).toBeVisible();

  // Id de OUTRO profissional → 404 (anti-IDOR: escopo tenant+profissional).
  await page.goto(`/profissional/atendimentos/${otherAppt.id}`);
  await expect(page.getByText('404')).toBeVisible();

  // O PRÓPRIO atendimento: iniciar → em andamento → concluir.
  await page.goto('/profissional');
  await waitForOverlay(page);
  await page.locator('a', { hasText: CLIENT_A }).click();
  await page.waitForURL(/atendimentos/);
  await waitForOverlay(page);
  await expect(page.getByText('Confirmado')).toBeVisible();

  await page.getByRole('button', { name: 'Marcar como iniciado' }).click();
  await expect(page.getByText('Em andamento')).toBeVisible();

  await page.getByRole('button', { name: 'Marcar como concluído' }).click();
  await expect(page.getByText('Concluído')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Marcar como concluído' })).toHaveCount(0);
});

test('acesso DESATIVADO bloqueia a área na hora (tela honesta)', async ({ page }) => {
  test.setTimeout(120_000);
  const { prisma } = await import('@smartatende/database');
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'agenda-e2e' } });
  const proA = await prisma.professional.findUniqueOrThrow({
    where: { tenantId_name: { tenantId: tenant.id, name: PRO_A } },
  });
  await prisma.professionalAccess.updateMany({
    where: { tenantId: tenant.id, professionalId: proA.id },
    data: { status: 'DISABLED' },
  });
  await prisma.$disconnect();

  await login(page, PROF_EMAIL, PROF_PASSWORD, /profissional/);
  await expect(page.getByRole('heading', { name: 'Sem acesso ativo' })).toBeVisible();
});
