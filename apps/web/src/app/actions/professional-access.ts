'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { hashPassword, prisma } from '@smartatende/database';
import { emailSchema, uuidSchema } from '@smartatende/validation';

import { getBaseUrl } from '@/lib/email/config';
import { sendEmail } from '@/lib/email/service';
import {
  claimProfessionalInvite,
  getActiveProfessionalAccessByUser,
  getProfessionalAccess,
  getProfessionalAppointment,
  listProfessionalAccesses,
  resendProfessionalInvite,
  resolveInviteToken,
  revokeProfessionalAccess,
  saveProfessionalAccess,
  setProfessionalAccessEnabled,
  type ProfessionalAccessView,
} from '@/lib/agenda/professional-access';
import { updateAppointmentStatus } from '@/lib/agenda/scheduling-core';
import { requestEvaluation } from '@/lib/evaluations/eval-request';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';
import { canManageTenant } from '@/lib/analytics';
import { createSession, getClientIp, getCurrentUser } from '@/lib/auth';
import { AuthRateLimitError, checkAuthRateLimit, resetAuthFailures } from '@/lib/rate-limit';

/**
 * Server Actions do acesso restrito do profissional (spec de evolução §6).
 * Lado ADMIN (gerenciar em Agenda→Profissionais): permissão canManageTenant
 * revalidada no servidor + tenant da sessão — o client nunca informa
 * escopo. Lado PROFISSIONAL: TODA ação revalida a linha ProfessionalAccess
 * ATIVA do usuário logado e escopa por tenant+professionalId do acesso
 * (anti-IDOR estrutural: ids de outros profissionais são negados aqui).
 */

export type ProfessionalAccessActionState = {
  errors?: { email?: string[] };
  message?: string;
  ok?: boolean;
};

const PERMISSION_MESSAGE = 'Seu perfil não tem permissão para gerenciar acessos.';
const GENERIC_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

function parseFlags(formData: FormData) {
  return {
    canUpdateStatus: formData.get('canUpdateStatus') === 'true',
    canAddNotes: formData.get('canAddNotes') === 'true',
    canRequestChanges: formData.get('canRequestChanges') === 'true',
  };
}

/** Convida um e-mail novo (link de 7 dias) ou vincula uma conta existente
 * na hora. Flags de ação configuráveis; tudo revalidado no servidor. */
export async function saveProfessionalAccessAction(
  _prevState: ProfessionalAccessActionState,
  formData: FormData,
): Promise<ProfessionalAccessActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PERMISSION_MESSAGE };

  const professionalId = String(formData.get('professionalId') ?? '');
  if (!uuidSchema.safeParse(professionalId).success) {
    return { message: 'Profissional inválido. Recarregue a página.' };
  }
  const email = String(formData.get('email') ?? '');
  if (!emailSchema.safeParse(email).success) {
    return { errors: { email: ['Informe um e-mail válido.'] } };
  }

  const existing = await getProfessionalAccess(user.tenant.id, professionalId);
  const outcome = await saveProfessionalAccess(user.tenant.id, {
    professionalId,
    email,
    ...parseFlags(formData),
  });
  if (outcome.kind === 'error') return { message: 'Profissional não encontrado.' };

  await prisma.auditLog.create({
    data: {
      action: 'professional_access.save',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { professionalId, kind: outcome.kind },
    },
  });

  if (outcome.kind === 'invited') {
    void sendEmail({
      template: 'professionalInvite',
      data: {
        professionalName: existing?.professionalName ?? 'Profissional',
        companyName: user.tenant.name,
        inviteLink: `${getBaseUrl()}/registrar?convite=${outcome.token}`,
        linked: false,
      },
      to: outcome.email,
      tenantId: user.tenant.id,
      userId: user.id,
    });
  } else {
    void sendEmail({
      template: 'professionalInvite',
      data: {
        professionalName: existing?.professionalName ?? 'Profissional',
        companyName: user.tenant.name,
        linked: true,
      },
      to: outcome.email,
      tenantId: user.tenant.id,
      userId: user.id,
    });
  }

  revalidatePath('/painel/agenda/profissionais', 'layout');
  return {
    ok: true,
    message:
      outcome.kind === 'linked'
        ? 'Acesso vinculado à conta existente.'
        : 'Convite enviado por e-mail (vale por 7 dias).',
  };
}

/** Reenvia o convite pendente (token NOVO — o anterior deixa de valer). */
export async function resendProfessionalInviteAction(
  _prevState: ProfessionalAccessActionState,
  formData: FormData,
): Promise<ProfessionalAccessActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PERMISSION_MESSAGE };

  const professionalId = String(formData.get('professionalId') ?? '');
  if (!uuidSchema.safeParse(professionalId).success) {
    return { message: 'Profissional inválido. Recarregue a página.' };
  }
  const result = await resendProfessionalInvite(user.tenant.id, professionalId);
  if (!result) return { message: 'Não há convite pendente para reenviar.' };

  const access = await getProfessionalAccess(user.tenant.id, professionalId);
  void sendEmail({
    template: 'professionalInvite',
    data: {
      professionalName: access?.professionalName ?? 'Profissional',
      companyName: user.tenant.name,
      inviteLink: `${getBaseUrl()}/registrar?convite=${result.token}`,
      linked: false,
    },
    to: result.email,
    tenantId: user.tenant.id,
    userId: user.id,
  });
  await prisma.auditLog.create({
    data: {
      action: 'professional_access.resend_invite',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { professionalId },
    },
  });

  revalidatePath('/painel/agenda/profissionais', 'layout');
  return { ok: true, message: 'Convite reenviado.' };
}

/** Ativa/desativa o acesso (desativar bloqueia /profissional na hora). */
export async function setProfessionalAccessEnabledAction(
  _prevState: ProfessionalAccessActionState,
  formData: FormData,
): Promise<ProfessionalAccessActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PERMISSION_MESSAGE };

  const professionalId = String(formData.get('professionalId') ?? '');
  const enabled = formData.get('enabled') === 'true';
  if (!uuidSchema.safeParse(professionalId).success) {
    return { message: 'Profissional inválido. Recarregue a página.' };
  }
  const changed = await setProfessionalAccessEnabled(user.tenant.id, professionalId, enabled);
  if (!changed) return { message: 'Acesso não encontrado.' };

  await prisma.auditLog.create({
    data: {
      action: enabled ? 'professional_access.enable' : 'professional_access.disable',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { professionalId },
    },
  });
  revalidatePath('/painel/agenda/profissionais', 'layout');
  return { ok: true, message: enabled ? 'Acesso ativado.' : 'Acesso desativado.' };
}

/** Revoga (apaga o acesso E a membership PROFISSIONAL; audit preserva). */
export async function revokeProfessionalAccessAction(
  _prevState: ProfessionalAccessActionState,
  formData: FormData,
): Promise<ProfessionalAccessActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PERMISSION_MESSAGE };

  const professionalId = String(formData.get('professionalId') ?? '');
  if (!uuidSchema.safeParse(professionalId).success) {
    return { message: 'Profissional inválido. Recarregue a página.' };
  }
  const result = await revokeProfessionalAccess(user.tenant.id, professionalId);
  if (!result) return { message: 'Acesso não encontrado.' };

  await prisma.auditLog.create({
    data: {
      action: 'professional_access.revoke',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { professionalId, removedUserId: result.removedUserId },
    },
  });
  revalidatePath('/painel/agenda/profissionais', 'layout');
  return { ok: true, message: 'Acesso revogado.' };
}

/** Listagem para a página de administração (revalidada pelo server). */
export async function getProfessionalAccessList(): Promise<ProfessionalAccessView[]> {
  const user = await getCurrentUser();
  if (!user || !canManageTenant(user.tenant.role)) return [];
  return listProfessionalAccesses(user.tenant.id);
}

// ─── Lado PROFISSIONAL (todas as permissões saem da linha de acesso) ──

export type ProfessionalActionState = {
  message?: string;
  ok?: boolean;
};

const PROFESSIONAL_DENIED = 'Você não tem permissão para esta ação nesta agenda.';

/** Resolve o acesso ATIVO do usuário logado (nulo = sem acesso). */
async function requireActiveAccess(user: Awaited<ReturnType<typeof getCurrentUser>>) {
  if (!user) return null;
  return getActiveProfessionalAccessByUser(user.id);
}

/** Marca iniciado/concluído (default desligado — só com canUpdateStatus). */
export async function professionalUpdateAppointmentStatusAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  const access = await requireActiveAccess(user);
  if (!access) return { message: 'Acesso não encontrado ou desativado.' };
  if (!access.canUpdateStatus) return { message: PROFESSIONAL_DENIED };

  const appointmentId = String(formData.get('appointmentId') ?? '');
  const status = String(formData.get('status') ?? '');
  if (!uuidSchema.safeParse(appointmentId).success) return { message: 'Agendamento inválido.' };
  if (status !== 'IN_PROGRESS' && status !== 'COMPLETED') {
    return { message: 'Transição inválida.' };
  }

  const appointment = await getProfessionalAppointment(
    access.tenantId,
    access.professionalId,
    appointmentId,
  );
  if (!appointment) return { message: 'Agendamento não encontrado.' };

  const result = await updateAppointmentStatus(access.tenantId, appointmentId, status, {
    actorSource: 'Painel',
    actorUserId: user.id,
  });
  if (!result.ok) return { message: 'Não foi possível alterar o status.' };

  // Concluído → convite de avaliação pós-serviço (mesmo fluxo do painel).
  if (result.changed && status === 'COMPLETED') {
    try {
      await requestEvaluation({
        type: 'SERVICE',
        channel: 'WHATSAPP',
        tenantId: access.tenantId,
        conversationId: appointment.conversationId,
        appointmentId,
        professionalId: access.professionalId,
        serviceId: appointment.serviceId,
      });
    } catch (error) {
      console.warn('[profissional] falha ao pedir avaliação pós-serviço:', error);
    }
  }

  revalidatePath('/profissional', 'layout');
  return {
    ok: true,
    message: status === 'IN_PROGRESS' ? 'Atendimento iniciado.' : 'Atendimento concluído.',
  };
}

/** Nota autorizada no atendimento (default desligado — canAddNotes). */
export async function professionalSaveNoteAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  const access = await requireActiveAccess(user);
  if (!access) return { message: 'Acesso não encontrado ou desativado.' };
  if (!access.canAddNotes) return { message: PROFESSIONAL_DENIED };

  const appointmentId = String(formData.get('appointmentId') ?? '');
  const note = String(formData.get('note') ?? '')
    .trim()
    .slice(0, 1000);
  if (!uuidSchema.safeParse(appointmentId).success) return { message: 'Agendamento inválido.' };
  if (!note) return { message: 'Escreva a nota antes de salvar.' };

  const appointment = await getProfessionalAppointment(
    access.tenantId,
    access.professionalId,
    appointmentId,
  );
  if (!appointment) return { message: 'Agendamento não encontrado.' };

  await prisma.appointment.update({
    where: { id: appointmentId },
    data: { internalNotes: note },
  });
  await prisma.auditLog.create({
    data: {
      action: 'appointment.note_professional',
      tenantId: access.tenantId,
      userId: user.id,
      metadata: { appointmentId },
    },
  });
  revalidatePath('/profissional', 'layout');
  return { ok: true, message: 'Nota salva.' };
}

/** Solicitação à empresa: não comparecimento, bloqueio de horário ou
 * alteração de agendamento (default ligado — canRequestChanges). Vira
 * notificação PROFESSIONAL_REQUEST para a gestão (nunca muda a agenda). */
export async function professionalRequestAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  const access = await requireActiveAccess(user);
  if (!access) return { message: 'Acesso não encontrado ou desativado.' };
  if (!access.canRequestChanges) return { message: PROFESSIONAL_DENIED };

  const appointmentId = String(formData.get('appointmentId') ?? '');
  const kind = String(formData.get('kind') ?? '');
  const note = String(formData.get('note') ?? '')
    .trim()
    .slice(0, 500);
  if (!uuidSchema.safeParse(appointmentId).success) return { message: 'Agendamento inválido.' };
  if (kind !== 'NO_SHOW' && kind !== 'BLOCK' && kind !== 'CHANGE') {
    return { message: 'Tipo de solicitação inválido.' };
  }

  const appointment = await getProfessionalAppointment(
    access.tenantId,
    access.professionalId,
    appointmentId,
  );
  if (!appointment) return { message: 'Agendamento não encontrado.' };

  const titles: Record<'NO_SHOW' | 'BLOCK' | 'CHANGE', string> = {
    NO_SHOW: `${access.professionalName} sinalizou não comparecimento`,
    BLOCK: `${access.professionalName} solicitou bloqueio de horário`,
    CHANGE: `${access.professionalName} solicitou alteração de agendamento`,
  };
  const bodies: Record<'NO_SHOW' | 'BLOCK' | 'CHANGE', string> = {
    NO_SHOW: `Cliente não compareceu ao atendimento de ${appointment.serviceName ?? 'serviço'} em ${appointment.date}.`,
    BLOCK: `Solicitação de bloqueio na agenda em ${appointment.date}.`,
    CHANGE: `Solicitação de alteração no agendamento de ${appointment.date}.`,
  };

  await prisma.notification.create({
    data: {
      tenantId: access.tenantId,
      kind: 'PROFESSIONAL_REQUEST',
      title: titles[kind],
      body: note ? `${bodies[kind]} ${note}` : bodies[kind],
      link: `/painel/agenda?data=${appointment.date}`,
      appointmentId,
    },
  });
  await prisma.auditLog.create({
    data: {
      action: 'appointment.request_professional',
      tenantId: access.tenantId,
      userId: user.id,
      metadata: { appointmentId, kind },
    },
  });
  // O sino da gestão atualiza via SSE (mesmo canal do painel).
  await publishConversationEvent({ tenantId: access.tenantId, type: 'notification' });
  return { ok: true, message: 'Solicitação enviada à empresa.' };
}

// ─── Registro pelo convite (token de 7 dias, consumo corrida-seguro) ──

export type InviteRegisterState = {
  errors?: { name?: string[]; password?: string[] };
  message?: string;
};

/**
 * Registro de quem chegou por /registrar?convite=TOKEN: cria a conta SEM
 * empresa nova (o tenant é o do convite), liga a membership PROFESSIONAL
 * e ativa o acesso. O e-mail vem do token resolvido no banco — o client
 * nunca informa para qual empresa o usuário entra. Conta já existente
 * no e-mail do convite → vincula a conta atual (sem pedir senha nova).
 */
export async function professionalInviteRegisterAction(
  token: string,
  _prevState: InviteRegisterState,
  formData: FormData,
): Promise<InviteRegisterState> {
  const invite = await resolveInviteToken(token);
  if (!invite) return { message: 'Convite inválido ou expirado. Peça um novo à empresa.' };

  const ip = await getClientIp();

  // Conta já existe no e-mail do convite → vincula e entra (não pede senha
  // nem cria conta duplicada).
  const existingUser = await prisma.user.findUnique({
    where: { email: invite.email },
    select: { id: true },
  });
  if (existingUser) {
    const claim = await claimProfessionalInvite(token, existingUser.id);
    if (claim === 'invalid') return { message: 'Convite inválido ou expirado.' };
    if (claim === 'already-member') {
      return { message: 'Seu acesso já está ativo. Entre com sua conta de sempre.' };
    }
    await prisma.auditLog.create({
      data: {
        action: 'user.register_invite_linked',
        userId: existingUser.id,
        tenantId: invite.tenantId,
        ip,
      },
    });
    await createSession(existingUser.id);
    redirect('/profissional');
  }

  const name = String(formData.get('name') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  if (name.length < 2 || name.length > 120) {
    return { errors: { name: ['Informe seu nome (2 a 120 caracteres).'] } };
  }
  const passwordError =
    password.length < 8 || password.length > 128
      ? 'A senha deve ter entre 8 e 128 caracteres.'
      : !/[a-z]/.test(password)
        ? 'A senha deve conter pelo menos uma letra minúscula.'
        : !/[A-Z]/.test(password)
          ? 'A senha deve conter pelo menos uma letra maiúscula.'
          : !/[0-9]/.test(password)
            ? 'A senha deve conter pelo menos um número.'
            : null;
  if (passwordError) return { errors: { password: [passwordError] } };

  try {
    await checkAuthRateLimit('register', invite.email, ip);
  } catch (error) {
    if (error instanceof AuthRateLimitError) return { message: error.message };
    throw error;
  }

  let userId = '';
  try {
    const passwordHash = await hashPassword(password);
    userId = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: { name, email: invite.email, passwordHash },
      });
      // Consumo corrida-seguro: só UM registro ativa o convite.
      const claimed = await tx.professionalAccess.updateMany({
        where: { id: invite.accessId, status: 'INVITED' },
        data: {
          userId: created.id,
          status: 'ACTIVE',
          activatedAt: new Date(),
          inviteTokenHash: null,
          inviteExpiresAt: null,
        },
      });
      if (claimed.count === 0) throw new Error('professional_invite_race');
      await tx.userTenant.create({
        data: { userId: created.id, tenantId: invite.tenantId, role: 'PROFESSIONAL' },
      });
      await tx.auditLog.create({
        data: { action: 'user.register_invite', userId: created.id, tenantId: invite.tenantId, ip },
      });
      return created.id;
    });
    await resetAuthFailures('register', invite.email, ip);
  } catch (error) {
    console.error('[auth] falha ao registrar pelo convite profissional:', error);
    return { message: GENERIC_ERROR };
  }

  await createSession(userId);
  redirect('/profissional');
}
