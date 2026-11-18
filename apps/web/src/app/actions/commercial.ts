'use server';

// ─── Server Actions da Inteligência Comercial (nov/2026) ───────────
// Tenant SEMPRE da sessão (anti-IDOR — o client nunca informa escopo).
// Rate limits protegem o custo de LLM; todas as mutações auditam.

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';

import { getCurrentUser } from '@/lib/auth';
import { qualifyContact } from '@/lib/commercial/qualification';
import {
  approveFollowUp,
  cancelFollowUp,
  proposeFollowUp,
  rejectFollowUp,
  retryFollowUp,
} from '@/lib/commercial/follow-up-core';
import { enforceFixedWindowRateLimit } from '@/lib/rate-limit-service';

export type CommercialFormState = {
  errors?: Record<string, string[]>;
  message?: string;
  ok?: boolean;
};

const GENERIC_ERROR = 'Não foi possível concluir. Tente novamente em instantes.';
const SESSION_EXPIRED = 'Sessão expirada. Entre novamente.';

/** Valida o id vindo do client e a posse pelo tenant (nunca confiar no form). */
async function resolveOwnedContact(
  tenantId: string,
  contactIdRaw: FormDataEntryValue | null,
): Promise<{ ok: true; contactId: string } | { ok: false; message: string }> {
  if (typeof contactIdRaw !== 'string' || !/^[0-9a-f-]{36}$/i.test(contactIdRaw)) {
    return { ok: false, message: 'Contato inválido.' };
  }
  const contact = await prisma.contact.findFirst({
    where: { id: contactIdRaw, tenantId },
    select: { id: true },
  });
  if (!contact) return { ok: false, message: 'Contato não encontrado.' };
  return { ok: true, contactId: contact.id };
}

/** Mesmo padrão para follow-up. */
async function resolveOwnedFollowUp(
  tenantId: string,
  followUpIdRaw: FormDataEntryValue | null,
): Promise<{ ok: true; followUpId: string } | { ok: false; message: string }> {
  if (typeof followUpIdRaw !== 'string' || !/^[0-9a-f-]{36}$/i.test(followUpIdRaw)) {
    return { ok: false, message: 'Acompanhamento inválido.' };
  }
  const followUp = await prisma.followUp.findFirst({
    where: { id: followUpIdRaw, tenantId },
    select: { id: true },
  });
  if (!followUp) return { ok: false, message: 'Acompanhamento não encontrado.' };
  return { ok: true, followUpId: followUp.id };
}

/** Qualifica UM contato com IA agora (rate limit por usuário: custo LLM). */
export async function qualifyContactAction(
  _prevState: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  try {
    await enforceFixedWindowRateLimit(`commercial:qualify:${user.id}`, 10, 60 * 60);
  } catch {
    return {
      message: 'Limite de qualificações atingido — aguarde alguns minutos e tente de novo.',
    };
  }

  const resolved = await resolveOwnedContact(user.tenant.id, formData.get('contactId'));
  if (!resolved.ok) return { message: resolved.message };

  try {
    await qualifyContact(user.tenant.id, resolved.contactId, { useAi: true });
  } catch (error) {
    if (error instanceof Error && error.message.includes('Contato não encontrado')) {
      return { message: 'Contato não encontrado.' };
    }
    console.error('[commercial] falha na qualificação manual:', error);
    return { message: GENERIC_ERROR };
  }

  await prisma.auditLog.create({
    data: {
      action: 'commercial.qualify',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { contactId: resolved.contactId },
    },
  });
  revalidatePath(`/painel/leads/${resolved.contactId}`);
  revalidatePath('/painel/leads');
  return { ok: true, message: 'Contato qualificado.' };
}

/** Propõe um follow-up por IA (rate limit por usuário: custo LLM). */
export async function proposeFollowUpAction(
  _prevState: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  try {
    await enforceFixedWindowRateLimit(`commercial:followup:propose:${user.id}`, 10, 60 * 60);
  } catch {
    return { message: 'Limite de propostas atingido — aguarde alguns minutos e tente de novo.' };
  }

  const resolved = await resolveOwnedContact(user.tenant.id, formData.get('contactId'));
  if (!resolved.ok) return { message: resolved.message };

  const result = await proposeFollowUp(user.tenant.id, resolved.contactId, {
    createdBy: user.id,
  });
  if (!result.ok) return { message: result.reason };

  await prisma.auditLog.create({
    data: {
      action: 'commercial.follow_up_proposed',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { followUpId: result.followUpId, contactId: resolved.contactId },
    },
  });
  revalidatePath(`/painel/leads/${resolved.contactId}`);
  revalidatePath('/painel/leads');
  return { ok: true, message: result.message };
}

/** Aprova um DRAFT e enfileira o envio (gates reais re-checados). */
export async function approveFollowUpAction(
  _prevState: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedFollowUp(user.tenant.id, formData.get('followUpId'));
  if (!resolved.ok) return { message: resolved.message };

  const result = await approveFollowUp(user.tenant.id, resolved.followUpId, user.id);
  if (!result.ok) return { message: result.reason };

  await prisma.auditLog.create({
    data: {
      action: 'commercial.follow_up_approved',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { followUpId: resolved.followUpId, waiting: result.waiting ?? null },
    },
  });
  revalidatePath('/painel/leads');
  return { ok: true, message: result.message };
}

/** Rejeita um DRAFT — nada é enviado. */
export async function rejectFollowUpAction(
  _prevState: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedFollowUp(user.tenant.id, formData.get('followUpId'));
  if (!resolved.ok) return { message: resolved.message };

  const result = await rejectFollowUp(user.tenant.id, resolved.followUpId, user.id);
  if (!result.ok) return { message: result.reason ?? GENERIC_ERROR };

  await prisma.auditLog.create({
    data: {
      action: 'commercial.follow_up_rejected',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { followUpId: resolved.followUpId },
    },
  });
  revalidatePath('/painel/leads');
  return { ok: true, message: 'Acompanhamento rejeitado.' };
}

/** Cancela DRAFT/APPROVED. */
export async function cancelFollowUpAction(
  _prevState: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedFollowUp(user.tenant.id, formData.get('followUpId'));
  if (!resolved.ok) return { message: resolved.message };

  const result = await cancelFollowUp(user.tenant.id, resolved.followUpId, user.id);
  if (!result.ok) return { message: result.reason ?? GENERIC_ERROR };

  await prisma.auditLog.create({
    data: {
      action: 'commercial.follow_up_cancelled',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { followUpId: resolved.followUpId },
    },
  });
  revalidatePath('/painel/leads');
  return { ok: true, message: 'Acompanhamento cancelado.' };
}

/** Tenta novamente um FAILED/APPROVED-aguardando (re-checa janela/conexão). */
export async function retryFollowUpAction(
  _prevState: CommercialFormState,
  formData: FormData,
): Promise<CommercialFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: SESSION_EXPIRED };

  const resolved = await resolveOwnedFollowUp(user.tenant.id, formData.get('followUpId'));
  if (!resolved.ok) return { message: resolved.message };

  const result = await retryFollowUp(user.tenant.id, resolved.followUpId, user.id);
  if (!result.ok) return { message: result.reason };

  revalidatePath('/painel/leads');
  return { ok: true, message: result.message };
}
