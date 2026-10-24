// ─── Acesso restrito do profissional (spec de evolução §6) ─────────
// O vínculo profissional↔conta NUNCA vem do frontend: só o admin cria
// (por e-mail de usuário existente = vincula na hora, ou convite por
// token hash-only com 7 dias, padrão PasswordResetToken). Permissões de
// TODA função da área /profissional são revalidadas AQUI contra a linha
// ProfessionalAccess do tenant — esconder menu nunca é segurança.
// Worker-safe (sem next/*): testes importam sem framework.

import type { Prisma } from '@smartatende/database';
import { prisma } from '@smartatende/database';
import { generateEmailToken, hashToken, isExpired } from '@/lib/email/tokens';

export const PROFESSIONAL_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 dias

export type ProfessionalAccessStatusKey = 'INVITED' | 'ACTIVE' | 'DISABLED';

export type ProfessionalAccessView = {
  id: string;
  professionalId: string;
  professionalName: string;
  email: string;
  userId: string | null;
  userName: string | null;
  status: ProfessionalAccessStatusKey;
  inviteExpiresAt: Date | null;
  canUpdateStatus: boolean;
  canAddNotes: boolean;
  canRequestChanges: boolean;
  invitedAt: Date;
  activatedAt: Date | null;
  revokedAt: Date | null;
};

const ACCESS_SELECT = {
  id: true,
  professionalId: true,
  email: true,
  userId: true,
  status: true,
  inviteExpiresAt: true,
  canUpdateStatus: true,
  canAddNotes: true,
  canRequestChanges: true,
  invitedAt: true,
  activatedAt: true,
  revokedAt: true,
  professional: { select: { name: true } },
  user: { select: { name: true } },
} as const;

type AccessRow = Prisma.ProfessionalAccessGetPayload<{ select: typeof ACCESS_SELECT }>;

function toAccessView(row: AccessRow): ProfessionalAccessView {
  return {
    id: row.id,
    professionalId: row.professionalId,
    professionalName: row.professional.name,
    email: row.email,
    userId: row.userId,
    userName: row.user?.name ?? null,
    status: row.status,
    inviteExpiresAt: row.inviteExpiresAt,
    canUpdateStatus: row.canUpdateStatus,
    canAddNotes: row.canAddNotes,
    canRequestChanges: row.canRequestChanges,
    invitedAt: row.invitedAt,
    activatedAt: row.activatedAt,
    revokedAt: row.revokedAt,
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Todos os acessos do tenant (UI de administração em Profissionais). */
export async function listProfessionalAccesses(
  tenantId: string,
): Promise<ProfessionalAccessView[]> {
  const rows = await prisma.professionalAccess.findMany({
    where: { tenantId },
    select: ACCESS_SELECT,
    orderBy: { invitedAt: 'asc' },
  });
  return rows.map(toAccessView);
}

/** Acesso de UM profissional (null = não existe ou não é do tenant). */
export async function getProfessionalAccess(
  tenantId: string,
  professionalId: string,
): Promise<ProfessionalAccessView | null> {
  const row = await prisma.professionalAccess.findFirst({
    where: { tenantId, professionalId },
    select: ACCESS_SELECT,
  });
  return row ? toAccessView(row) : null;
}

export type SaveAccessOutcome =
  | { kind: 'linked'; email: string; userName: string }
  | { kind: 'invited'; email: string; token: string }
  | { kind: 'error'; error: 'professional-not-found' };

export type AccessFlags = {
  canUpdateStatus: boolean;
  canAddNotes: boolean;
  canRequestChanges: boolean;
};

/**
 * Cria/atualiza o acesso de um profissional.
 * - E-mail de usuário EXISTENTE → vincula na hora (status ACTIVE, sem
 *   token): o login atual do profissional já abre /profissional.
 * - E-mail novo → convite INVITED com token novo (hash-only no banco);
 *   o token cru volta para a action enviar no e-mail.
 * - Acesso existente → atualiza flags/e-mail preservando o status
 *   (DISABLED explícito não "religa" sozinho).
 */
export async function saveProfessionalAccess(
  tenantId: string,
  input: { professionalId: string; email: string } & AccessFlags,
): Promise<SaveAccessOutcome> {
  const professional = await prisma.professional.findFirst({
    where: { id: input.professionalId, tenantId },
    select: { id: true },
  });
  if (!professional) return { kind: 'error', error: 'professional-not-found' };

  const email = normalizeEmail(input.email);
  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true },
  });

  const flags = {
    canUpdateStatus: input.canUpdateStatus,
    canAddNotes: input.canAddNotes,
    canRequestChanges: input.canRequestChanges,
  };

  if (existingUser) {
    // Vincula (ou atualiza) — status DISABLED só reabre com ação explícita.
    const existing = await prisma.professionalAccess.findUnique({
      where: { professionalId: input.professionalId },
      select: { id: true },
    });
    if (existing) {
      await prisma.professionalAccess.update({
        where: { id: existing.id },
        data: {
          email,
          userId: existingUser.id,
          inviteTokenHash: null,
          inviteExpiresAt: null,
          revokedAt: null,
          ...flags,
        },
      });
    } else {
      try {
        await prisma.professionalAccess.create({
          data: {
            tenantId,
            professionalId: input.professionalId,
            status: 'ACTIVE',
            email,
            userId: existingUser.id,
            activatedAt: new Date(),
            ...flags,
          },
        });
      } catch (error) {
        // Corrida no unique(professionalId): o segundo salvamento atualiza.
        if ((error as { code?: string }).code === 'P2002') {
          await prisma.professionalAccess.update({
            where: { professionalId: input.professionalId },
            data: {
              email,
              userId: existingUser.id,
              inviteTokenHash: null,
              inviteExpiresAt: null,
              revokedAt: null,
              ...flags,
            },
          });
        } else {
          throw error;
        }
      }
    }
    return { kind: 'linked', email, userName: existingUser.name };
  }

  const token = generateEmailToken();
  const inviteData = {
    email,
    userId: null,
    status: 'INVITED' as const,
    inviteTokenHash: hashToken(token),
    inviteExpiresAt: new Date(Date.now() + PROFESSIONAL_INVITE_TTL_MS),
    activatedAt: null,
    revokedAt: null,
    ...flags,
  };
  const existing = await prisma.professionalAccess.findUnique({
    where: { professionalId: input.professionalId },
    select: { id: true, status: true, userId: true },
  });
  if (existing) {
    await prisma.professionalAccess.update({
      where: { id: existing.id },
      data: {
        ...inviteData,
        invitedAt: new Date(),
        // DISABLED explícito não "religa" sozinho: salvar flags/e-mail de
        // um acesso desativado mantém o bloqueio (e o usuário vinculado)
        // até a ação explícita de reativar — nunca um salvamento silencioso.
        ...(existing.status === 'DISABLED'
          ? { status: 'DISABLED' as const, userId: existing.userId }
          : {}),
      },
    });
  } else {
    try {
      await prisma.professionalAccess.create({
        data: {
          tenantId,
          professionalId: input.professionalId,
          invitedAt: new Date(),
          ...inviteData,
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        await prisma.professionalAccess.update({
          where: { professionalId: input.professionalId },
          data: { ...inviteData, invitedAt: new Date() },
        });
      } else {
        throw error;
      }
    }
  }
  return { kind: 'invited', email, token };
}

/** Reenvia o convite (token NOVO, expiração nova). null = sem convite
 * pendente (já ativo/desativado) ou profissional inexistente. */
export async function resendProfessionalInvite(
  tenantId: string,
  professionalId: string,
): Promise<{ email: string; token: string } | null> {
  const token = generateEmailToken();
  const result = await prisma.professionalAccess.updateMany({
    where: { tenantId, professionalId, status: 'INVITED' },
    data: {
      inviteTokenHash: hashToken(token),
      inviteExpiresAt: new Date(Date.now() + PROFESSIONAL_INVITE_TTL_MS),
      invitedAt: new Date(),
    },
  });
  if (result.count === 0) return null;
  const access = await prisma.professionalAccess.findFirst({
    where: { tenantId, professionalId },
    select: { email: true },
  });
  return access ? { email: access.email, token } : null;
}

/** Ativa/desativa o acesso (DISABLED bloqueia /profissional na hora —
 * o layout resolve a linha ACTIVE a cada request). */
export async function setProfessionalAccessEnabled(
  tenantId: string,
  professionalId: string,
  enabled: boolean,
): Promise<boolean> {
  const result = await prisma.professionalAccess.updateMany({
    where: { tenantId, professionalId },
    data: {
      status: enabled ? 'ACTIVE' : 'DISABLED',
      ...(enabled ? { activatedAt: new Date() } : { revokedAt: new Date() }),
    },
  });
  return result.count > 0;
}

/**
 * Revoga o acesso: apaga a linha de acesso E a membership PROFISSIONAL
 * do usuário naquele tenant (o vínculo do painel some junto — não fica
 * órfão apontando para /profissional). O histórico (AuditLog) preserva
 * o rastro. Devolve o userId removido (null = convite nunca ativado).
 */
export async function revokeProfessionalAccess(
  tenantId: string,
  professionalId: string,
): Promise<{ removedUserId: string | null } | null> {
  const access = await prisma.professionalAccess.findFirst({
    where: { tenantId, professionalId },
    select: { id: true, userId: true },
  });
  if (!access) return null;

  await prisma.$transaction(async (tx) => {
    await tx.professionalAccess.delete({ where: { id: access.id } });
    if (access.userId) {
      await tx.userTenant.deleteMany({
        where: { userId: access.userId, tenantId, role: 'PROFESSIONAL' },
      });
    }
  });
  return { removedUserId: access.userId };
}

/** Acesso ATIVO do usuário logado (a área /profissional resolve AQUI,
 * nunca por parâmetro de URL). null = sem acesso ou desativado. */
export async function getActiveProfessionalAccessByUser(userId: string): Promise<{
  accessId: string;
  tenantId: string;
  tenantName: string;
  professionalId: string;
  professionalName: string;
  canUpdateStatus: boolean;
  canAddNotes: boolean;
  canRequestChanges: boolean;
} | null> {
  const row = await prisma.professionalAccess.findFirst({
    where: { userId, status: 'ACTIVE' },
    select: {
      id: true,
      tenantId: true,
      professionalId: true,
      canUpdateStatus: true,
      canAddNotes: true,
      canRequestChanges: true,
      tenant: { select: { name: true } },
      professional: { select: { name: true } },
    },
  });
  if (!row) return null;
  return {
    accessId: row.id,
    tenantId: row.tenantId,
    tenantName: row.tenant.name,
    professionalId: row.professionalId,
    professionalName: row.professional.name,
    canUpdateStatus: row.canUpdateStatus,
    canAddNotes: row.canAddNotes,
    canRequestChanges: row.canRequestChanges,
  };
}

export type ResolvedInvite = {
  accessId: string;
  tenantId: string;
  tenantName: string;
  professionalId: string;
  professionalName: string;
  email: string;
};

/** Resolve um token de convite (sem consumir): convite PENDENTE e válido.
 * null = token inválido, expirado ou convite já ativado. */
export async function resolveInviteToken(token: string): Promise<ResolvedInvite | null> {
  const row = await prisma.professionalAccess.findUnique({
    where: { inviteTokenHash: hashToken(token) },
    select: {
      id: true,
      tenantId: true,
      professionalId: true,
      email: true,
      status: true,
      inviteExpiresAt: true,
      tenant: { select: { name: true } },
      professional: { select: { name: true } },
    },
  });
  if (!row || row.status !== 'INVITED') return null;
  if (!row.inviteExpiresAt || isExpired(row.inviteExpiresAt)) return null;
  return {
    accessId: row.id,
    tenantId: row.tenantId,
    tenantName: row.tenant.name,
    professionalId: row.professionalId,
    professionalName: row.professional.name,
    email: row.email,
  };
}

/**
 * Consome o convite no registro (corrida-segura: updateMany condicionado
 * a status INVITED — só UM usuário ativa). Cria/atualiza a membership
 * PROFISSIONAL no tenant e liga o acesso. 'already-member' = o usuário
 * já tem acesso ativo (idempotente, re-login).
 */
export async function claimProfessionalInvite(
  token: string,
  userId: string,
): Promise<{ tenantId: string; professionalId: string } | 'invalid' | 'already-member'> {
  const hash = hashToken(token);
  const access = await prisma.professionalAccess.findUnique({
    where: { inviteTokenHash: hash },
    select: {
      id: true,
      tenantId: true,
      professionalId: true,
      status: true,
      inviteExpiresAt: true,
      userId: true,
    },
  });
  if (!access || !access.inviteExpiresAt || isExpired(access.inviteExpiresAt)) return 'invalid';
  if (access.status === 'ACTIVE' && access.userId === userId) return 'already-member';
  if (access.status !== 'INVITED') return 'invalid';

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.professionalAccess.updateMany({
      where: { id: access.id, status: 'INVITED' },
      data: {
        userId,
        status: 'ACTIVE',
        activatedAt: new Date(),
        inviteTokenHash: null,
        inviteExpiresAt: null,
      },
    });
    if (claimed.count === 0) return 'invalid' as const;

    const membership = await tx.userTenant.findUnique({
      where: { userId_tenantId: { userId, tenantId: access.tenantId } },
      select: { id: true },
    });
    if (membership) {
      await tx.userTenant.update({
        where: { id: membership.id },
        data: { role: 'PROFESSIONAL' },
      });
    } else {
      await tx.userTenant.create({
        data: { userId, tenantId: access.tenantId, role: 'PROFESSIONAL' },
      });
    }
    return { tenantId: access.tenantId, professionalId: access.professionalId };
  });
}

// ─── Dados da agenda do profissional (sempre escopados a tenant +
// professionalId — anti-IDOR estrutural: a action nunca aceita outro
// profissional) ──────────────────────────────────────────────────────

export type ProfessionalAppointmentView = {
  id: string;
  date: string; // 'YYYY-MM-DD' (Brasília)
  startMinutes: number;
  durationMinutes: number;
  status: string;
  clientName: string;
  clientPhone: string | null;
  serviceId: string | null;
  serviceName: string | null;
  notes: string | null;
  internalNotes: string | null;
  conversationId: string | null;
};

const APPOINTMENT_SELECT = {
  id: true,
  date: true,
  startMinutes: true,
  durationMinutes: true,
  status: true,
  notes: true,
  internalNotes: true,
  clientPhone: true,
  conversationId: true,
  contact: { select: { name: true, phone: true } },
  service: { select: { id: true, name: true } },
} as const;

function toAppointmentView(
  row: Prisma.AppointmentGetPayload<{ select: typeof APPOINTMENT_SELECT }>,
): ProfessionalAppointmentView {
  return {
    id: row.id,
    date: row.date,
    startMinutes: row.startMinutes,
    durationMinutes: row.durationMinutes,
    status: row.status,
    clientName: row.contact?.name ?? row.notes ?? 'Cliente',
    clientPhone: row.contact?.phone ?? row.clientPhone,
    serviceId: row.service?.id ?? null,
    serviceName: row.service?.name ?? null,
    notes: row.notes,
    internalNotes: row.internalNotes,
    conversationId: row.conversationId,
  };
}

/** Agenda do profissional no intervalo de datas (inclusive, civil BR). */
export async function listProfessionalAppointments(
  tenantId: string,
  professionalId: string,
  opts: { from?: string; to?: string; includePastToday?: boolean } = {},
): Promise<ProfessionalAppointmentView[]> {
  const rows = await prisma.appointment.findMany({
    where: {
      tenantId,
      professionalId,
      ...(opts.from || opts.to
        ? {
            date: {
              ...(opts.from ? { gte: opts.from } : {}),
              ...(opts.to ? { lte: opts.to } : {}),
            },
          }
        : {}),
    },
    orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
    take: 200,
    select: APPOINTMENT_SELECT,
  });
  return rows.map(toAppointmentView);
}

/** UM agendamento do profissional (null = não existe ou não é dele —
 * a action nega qualquer id de outro profissional/tenant). */
export async function getProfessionalAppointment(
  tenantId: string,
  professionalId: string,
  appointmentId: string,
): Promise<ProfessionalAppointmentView | null> {
  const row = await prisma.appointment.findFirst({
    where: { id: appointmentId, tenantId, professionalId },
    select: APPOINTMENT_SELECT,
  });
  return row ? toAppointmentView(row) : null;
}

/** 'YYYY-MM-DD' civil de hoje em Brasília (UTC-3 fixo). */
export function brazilCivilToday(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
