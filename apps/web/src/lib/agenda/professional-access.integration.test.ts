/**
 * Acesso restrito do profissional (spec de evolução §6) no banco REAL:
 * vínculo por usuário existente (ACTIVE na hora, sem token), convite por
 * token hash-only resolvível/consumível (corrida-seguro, expira em 7
 * dias), reenvio, desativar/reativar, revogar remove a membership, e o
 * escopo tenant+professionalId de TODA leitura de agenda (anti-IDOR
 * estrutural — id de outro profissional/tenant devolve null).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';

import { hashToken } from '@/lib/email/tokens';
import {
  brazilCivilToday,
  claimProfessionalInvite,
  getActiveProfessionalAccessByUser,
  getProfessionalAccess,
  getProfessionalAppointment,
  listProfessionalAccesses,
  listProfessionalAppointments,
  resolveInviteToken,
  resendProfessionalInvite,
  revokeProfessionalAccess,
  saveProfessionalAccess,
  setProfessionalAccessEnabled,
} from '@/lib/agenda/professional-access';

const runId = randomUUID().slice(0, 8);

let tenantA = '';
let tenantB = '';
let proA = '';
let proA2 = '';
let proA3 = '';
let proA4 = '';
let proB = '';
const userIds: string[] = [];

async function createTenant(slug: string): Promise<string> {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `${slug}-${runId}`, name: `Acesso ${slug}`, planId: plan.id },
  });
  await prisma.subscription.create({
    data: { tenantId: tenant.id, planId: plan.id, status: 'ACTIVE' },
  });
  return tenant.id;
}

async function createUser(email: string, name: string): Promise<string> {
  const user = await prisma.user.create({
    data: { email, name, passwordHash: 'hash-ficticio' },
  });
  userIds.push(user.id);
  return user.id;
}

beforeAll(async () => {
  tenantA = await createTenant('acesso-a');
  tenantB = await createTenant('acesso-b');

  const [a, a2, a3, a4, b] = await Promise.all([
    prisma.professional.create({ data: { tenantId: tenantA, name: 'Dra. A' } }),
    prisma.professional.create({ data: { tenantId: tenantA, name: 'Dr. A2' } }),
    prisma.professional.create({ data: { tenantId: tenantA, name: 'Dra. A3' } }),
    prisma.professional.create({ data: { tenantId: tenantA, name: 'Dr. A4' } }),
    prisma.professional.create({ data: { tenantId: tenantB, name: 'Dr. B' } }),
  ]);
  proA = a.id;
  proA2 = a2.id;
  proA3 = a3.id;
  proA4 = a4.id;
  proB = b.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('criação de acesso (vínculo vs convite)', () => {
  it('e-mail novo → convite INVITED com token hash-only resolvível e flags', async () => {
    const email = `duda-${runId}@exemplo.com`;
    const outcome = await saveProfessionalAccess(tenantA, {
      professionalId: proA,
      email: ` DUDA-${runId}@EXEMPLO.COM `,
      canUpdateStatus: true,
      canAddNotes: true,
      canRequestChanges: false,
    });
    expect(outcome.kind).toBe('invited');
    if (outcome.kind !== 'invited') return;
    // Token url-safe de 43 chars — nunca persistido em claro.
    expect(outcome.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(outcome.email).toBe(email); // normalizado minúsculo/trim

    const resolved = await resolveInviteToken(outcome.token);
    expect(resolved).not.toBeNull();
    expect(resolved?.email).toBe(email);
    expect(resolved?.professionalId).toBe(proA);
    expect(resolved?.professionalName).toBe('Dra. A');
    expect(resolved?.tenantId).toBe(tenantA);

    const access = await getProfessionalAccess(tenantA, proA);
    expect(access?.status).toBe('INVITED');
    expect(access?.canUpdateStatus).toBe(true);
    expect(access?.canAddNotes).toBe(true);
    expect(access?.canRequestChanges).toBe(false);
    // Hash-only: o banco NUNCA guarda o token cru.
    expect(access?.inviteExpiresAt).not.toBeNull();
    const row = await prisma.professionalAccess.findUniqueOrThrow({
      where: { professionalId: proA },
    });
    expect(row.inviteTokenHash).toBe(hashToken(outcome.token));
  });

  it('e-mail de usuário EXISTENTE → vincula na hora (ACTIVE, sem token)', async () => {
    const userId = await createUser(`link-${runId}@exemplo.com`, 'Vínculo');
    const outcome = await saveProfessionalAccess(tenantA, {
      professionalId: proA2,
      email: `link-${runId}@exemplo.com`,
      canUpdateStatus: false,
      canAddNotes: false,
      canRequestChanges: true,
    });
    expect(outcome).toEqual({
      kind: 'linked',
      email: `link-${runId}@exemplo.com`,
      userName: 'Vínculo',
    });

    const access = await getProfessionalAccess(tenantA, proA2);
    expect(access?.status).toBe('ACTIVE');
    expect(access?.userId).toBe(userId);
    expect(access?.inviteExpiresAt).toBeNull();

    const active = await getActiveProfessionalAccessByUser(userId);
    expect(active?.professionalId).toBe(proA2);
    expect(active?.tenantId).toBe(tenantA);
    expect(active?.tenantName).toContain('Acesso acesso-a');
  });

  it('profissional de outro tenant (ou inexistente) → professional-not-found', async () => {
    const outcome = await saveProfessionalAccess(tenantA, {
      professionalId: proB, // pertence ao tenant B
      email: `invasor-${runId}@exemplo.com`,
      canUpdateStatus: false,
      canAddNotes: false,
      canRequestChanges: false,
    });
    expect(outcome).toEqual({ kind: 'error', error: 'professional-not-found' });
  });
});

describe('convite: reenvio, expiração e consumo', () => {
  it('salvar de novo gera token NOVO; o token antigo deixa de resolver', async () => {
    const first = await saveProfessionalAccess(tenantA, {
      professionalId: proA,
      email: `duda-${runId}@exemplo.com`,
      canUpdateStatus: true,
      canAddNotes: true,
      canRequestChanges: false,
    });
    if (first.kind !== 'invited') throw new Error('esperava convite');
    expect(await resolveInviteToken(first.token)).not.toBeNull();

    const second = await saveProfessionalAccess(tenantA, {
      professionalId: proA,
      email: `duda-${runId}@exemplo.com`,
      canUpdateStatus: true,
      canAddNotes: true,
      canRequestChanges: false,
    });
    if (second.kind !== 'invited') throw new Error('esperava convite');
    expect(second.token).not.toBe(first.token);
    expect(await resolveInviteToken(second.token)).not.toBeNull();
    expect(await resolveInviteToken(first.token)).toBeNull();
    expect((await listProfessionalAccesses(tenantA)).length).toBe(2); // proA + proA2
  });

  it('reenvio só para convite PENDENTE; acesso ATIVO → null', async () => {
    const resend = await resendProfessionalInvite(tenantA, proA);
    expect(resend).not.toBeNull();
    expect(await resolveInviteToken(resend!.token)).not.toBeNull();

    // proA2 já está ACTIVE (vínculo) — reenvio não existe.
    expect(await resendProfessionalInvite(tenantA, proA2)).toBeNull();
  });

  it('token expirado não resolve nem é consumível', async () => {
    const invited = await saveProfessionalAccess(tenantA, {
      professionalId: proA4,
      email: `expirado-${runId}@exemplo.com`,
      canUpdateStatus: false,
      canAddNotes: false,
      canRequestChanges: true,
    });
    if (invited.kind !== 'invited') throw new Error('esperava convite');
    await prisma.professionalAccess.update({
      where: { professionalId: proA4 },
      data: { inviteExpiresAt: new Date(Date.now() - 60_000) },
    });
    expect(await resolveInviteToken(invited.token)).toBeNull();

    const user = await createUser(`expirado-user-${runId}@exemplo.com`, 'Expirado');
    expect(await claimProfessionalInvite(invited.token, user)).toBe('invalid');
  });

  it('consumo do convite: ACTIVE + membership PROFISSIONAL; corrida = inválido', async () => {
    const invited = await saveProfessionalAccess(tenantA, {
      professionalId: proA3,
      email: `consumo-${runId}@exemplo.com`,
      canUpdateStatus: true,
      canAddNotes: false,
      canRequestChanges: true,
    });
    if (invited.kind !== 'invited') throw new Error('esperava convite');
    const profUser = await createUser(`prof-${runId}@exemplo.com`, 'Profissional');

    const claimed = await claimProfessionalInvite(invited.token, profUser);
    expect(claimed).toEqual({ tenantId: tenantA, professionalId: proA3 });

    const access = await getProfessionalAccess(tenantA, proA3);
    expect(access?.status).toBe('ACTIVE');
    expect(access?.userId).toBe(profUser);

    // Membership criada (create path — usuário sem vínculo anterior).
    const membership = await prisma.userTenant.findUniqueOrThrow({
      where: { userId_tenantId: { userId: profUser, tenantId: tenantA } },
    });
    expect(membership.role).toBe('PROFESSIONAL');

    // O token foi consumido: um SEGUNDO usuário na corrida é recusado.
    const secondUser = await createUser(`segundo-${runId}@exemplo.com`, 'Segundo');
    expect(await claimProfessionalInvite(invited.token, secondUser)).toBe('invalid');
    // E o mesmo convite não resolve mais.
    expect(await resolveInviteToken(invited.token)).toBeNull();

    // Re-login do MESMO usuário com acesso ativo é idempotente
    // (estado ACTIVE + userId igual — não é erro nem nova membership).
    await prisma.professionalAccess.update({
      where: { professionalId: proA3 },
      data: {
        inviteTokenHash: hashToken(invited.token),
        inviteExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(await claimProfessionalInvite(invited.token, profUser)).toBe('already-member');
    const memberships = await prisma.userTenant.count({
      where: { userId: profUser, tenantId: tenantA },
    });
    expect(memberships).toBe(1);
  });
});

describe('ativar/desativar/revogar', () => {
  it('desativar bloqueia o acesso NA HORA; reativar devolve', async () => {
    const profUser = await prisma.user.findUniqueOrThrow({
      where: { email: `prof-${runId}@exemplo.com` },
    });
    expect((await getActiveProfessionalAccessByUser(profUser.id))?.professionalId).toBe(proA3);

    expect(await setProfessionalAccessEnabled(tenantA, proA3, false)).toBe(true);
    expect(await getActiveProfessionalAccessByUser(profUser.id)).toBeNull();
    expect((await getProfessionalAccess(tenantA, proA3))?.status).toBe('DISABLED');

    // Salvar de novo NÃO religa acesso DISABLED sem ação explícita.
    await saveProfessionalAccess(tenantA, {
      professionalId: proA3,
      email: `consumo-${runId}@exemplo.com`,
      canUpdateStatus: true,
      canAddNotes: false,
      canRequestChanges: true,
    });
    expect((await getProfessionalAccess(tenantA, proA3))?.status).toBe('DISABLED');

    expect(await setProfessionalAccessEnabled(tenantA, proA3, true)).toBe(true);
    expect(await getActiveProfessionalAccessByUser(profUser.id)).not.toBeNull();

    // Escopo: a action de OUTRO tenant não acha este acesso.
    expect(await setProfessionalAccessEnabled(tenantB, proA3, false)).toBe(false);
  });

  it('revogar remove o acesso E a membership PROFISSIONAL (sem órfão)', async () => {
    const profUser = await prisma.user.findUniqueOrThrow({
      where: { email: `prof-${runId}@exemplo.com` },
    });
    const revoked = await revokeProfessionalAccess(tenantA, proA3);
    expect(revoked?.removedUserId).toBe(profUser.id);

    expect(await getProfessionalAccess(tenantA, proA3)).toBeNull();
    expect(
      await prisma.userTenant.count({
        where: { userId: profUser.id, tenantId: tenantA, role: 'PROFESSIONAL' },
      }),
    ).toBe(0);
    expect(await getActiveProfessionalAccessByUser(profUser.id)).toBeNull();

    // Revogar de novo (ou de outro tenant) → null.
    expect(await revokeProfessionalAccess(tenantA, proA3)).toBeNull();
  });
});

describe('agenda do profissional: escopo tenant + professionalId', () => {
  it('listas e detalhe devolvem SÓ o que é do profissional (anti-IDOR)', async () => {
    const contact = await prisma.contact.create({
      data: { tenantId: tenantA, name: 'Cliente Appt', phone: '5511999999999', type: 'LEAD' },
    });
    const apptA1 = await prisma.appointment.create({
      data: {
        tenantId: tenantA,
        professionalId: proA,
        contactId: contact.id,
        date: '2026-11-05',
        startMinutes: 480,
      },
    });
    const apptA2 = await prisma.appointment.create({
      data: {
        tenantId: tenantA,
        professionalId: proA2,
        notes: 'Sem contato',
        date: '2026-11-05',
        startMinutes: 540,
      },
    });
    await prisma.appointment.create({
      data: { tenantId: tenantB, professionalId: proB, date: '2026-11-05', startMinutes: 480 },
    });

    const mine = await listProfessionalAppointments(tenantA, proA, {
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(mine.map((row) => row.id)).toEqual([apptA1.id]);
    expect(mine[0]?.clientName).toBe('Cliente Appt');
    expect(mine[0]?.clientPhone).toBe('5511999999999');

    // Id de OUTRO profissional do MESMO tenant → null (404 no painel).
    expect(await getProfessionalAppointment(tenantA, proA, apptA2.id)).toBeNull();
    // Id do MESMO profissional por OUTRO tenant → null.
    expect(await getProfessionalAppointment(tenantB, proA, apptA1.id)).toBeNull();

    const detail = await getProfessionalAppointment(tenantA, proA, apptA1.id);
    expect(detail?.id).toBe(apptA1.id);
    expect(detail?.startMinutes).toBe(480);

    // Intervalo de datas respeitado.
    expect(await listProfessionalAppointments(tenantA, proA, { from: '2026-12-01' })).toEqual([]);
  });
});

describe('data civil brasileira', () => {
  it('desloca UTC-3 (23h59 UTC ainda é o dia anterior em BRT)', () => {
    expect(brazilCivilToday(new Date('2026-10-24T02:59:00Z'))).toBe('2026-10-23');
    expect(brazilCivilToday(new Date('2026-10-24T03:00:00Z'))).toBe('2026-10-24');
  });
});
