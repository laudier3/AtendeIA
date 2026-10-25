'use server';

// ─── Actions do pré-prontuário (painel) ─────────────────────────────
// Toda mutação é revalidada no servidor com a sessão do tenant e o papel
// canManageTenant (Dono/Admin/Gerente) — o client apenas reflete. O CPF
// entra mascarado e é validado matematicamente (dígitos verificadores)
// antes de gravar SÓ os dígitos em Contact.document; inválido NUNCA é
// salvo (LGPD: minimização + fonte única). Auditoria registra a ação sem
// conteúdo sensível.

import { revalidatePath } from 'next/cache';

import { prisma } from '@smartatende/database';
import { isValidCpf, onlyDigits } from '@smartatende/validation';

import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { refreshPreChartMissingFields, reviewPreChart } from '@/lib/agenda/prechart-core';

export type PreChartActionState = {
  ok: boolean;
  message: string | null;
};

/**
 * Salva os dados do pré-prontuário: identidade do contato (nome, CPF,
 * nascimento) e motivo/observações do agendamento. Depois de gravar,
 * recalcula os campos pendentes (DRAFT → PENDING_REVIEW quando tudo foi
 * preenchido).
 */
export async function savePreChartAction(
  _prev: PreChartActionState,
  formData: FormData,
): Promise<PreChartActionState> {
  const user = await requireTenantSession();
  if (!canManageTenant(user.tenant.role)) {
    return { ok: false, message: 'Você não tem permissão para editar o pré-prontuário.' };
  }

  const appointmentId = String(formData.get('appointmentId') ?? '').trim();
  if (!appointmentId) return { ok: false, message: 'Agendamento inválido.' };

  // O pré-prontuário (e o agendamento) têm que ser DESTE tenant — nunca
  // confiar em ids do formulário (anti-IDOR).
  const preChart = await prisma.preChart.findFirst({
    where: { appointmentId, tenantId: user.tenant.id },
    select: { id: true, contactId: true },
  });
  if (!preChart) {
    return { ok: false, message: 'Este agendamento não tem pré-prontuário.' };
  }

  const name = String(formData.get('name') ?? '').trim();
  if (!name) return { ok: false, message: 'O nome completo do cliente é obrigatório.' };

  const documentRaw = String(formData.get('document') ?? '').trim();
  const document = onlyDigits(documentRaw);
  if (documentRaw && (!isValidCpf(documentRaw) || document.length !== 11)) {
    return { ok: false, message: 'CPF inválido — confira os dígitos (nada foi salvo).' };
  }

  const birthDateRaw = String(formData.get('birthDate') ?? '').trim();
  const birthDate = birthDateRaw ? new Date(`${birthDateRaw}T12:00:00.000Z`) : null;
  if (birthDateRaw && Number.isNaN(birthDate!.getTime())) {
    return { ok: false, message: 'Data de nascimento inválida.' };
  }

  const reason =
    String(formData.get('reason') ?? '')
      .trim()
      .slice(0, 1000) || null;
  const clientObservations =
    String(formData.get('clientObservations') ?? '')
      .trim()
      .slice(0, 2000) || null;

  try {
    await prisma.$transaction(async (tx) => {
      // Contato vinculado: atualiza identidade (fonte única do CPF). Sem
      // contato vinculado o CPF/nascimento ficam pendentes — missingFields
      // continua cobrando o vínculo.
      if (preChart.contactId) {
        await tx.contact.update({
          where: { id: preChart.contactId },
          data: {
            name,
            ...(document ? { document } : {}),
            birthDate,
          },
        });
      }
      await tx.appointment.update({
        where: { id: appointmentId },
        data: { clientReason: reason, clientObservations },
      });
      await tx.auditLog.create({
        data: {
          action: 'prechart.update',
          tenantId: user.tenant.id,
          userId: user.id,
          metadata: { appointmentId },
        },
      });
    });
  } catch (error) {
    // Índice único parcial Contact(tenantId, document): CPF que já pertence
    // a OUTRO contato da empresa — erro honesto, nada foi salvo.
    if ((error as { code?: string }).code === 'P2002') {
      return { ok: false, message: 'Este CPF já pertence a outro contato da sua empresa.' };
    }
    throw error;
  }

  await refreshPreChartMissingFields(user.tenant.id, appointmentId);
  revalidatePath('/painel/agenda');
  revalidatePath('/painel/agenda/agendamentos');
  return { ok: true, message: 'Pré-prontuário salvo.' };
}

/** Revisão humana (Dono/Admin/Gerente): DRAFT ou PENDING_REVIEW →
 * REVIEWED com QUEM e quando (idempotente). */
export async function reviewPreChartAction(
  _prev: PreChartActionState,
  formData: FormData,
): Promise<PreChartActionState> {
  const user = await requireTenantSession();
  if (!canManageTenant(user.tenant.role)) {
    return { ok: false, message: 'Você não tem permissão para revisar o pré-prontuário.' };
  }

  const appointmentId = String(formData.get('appointmentId') ?? '').trim();
  if (!appointmentId) return { ok: false, message: 'Agendamento inválido.' };

  const result = await reviewPreChart(user.tenant.id, appointmentId, user.id);
  if (!result.ok) return { ok: false, message: 'Pré-prontuário não encontrado.' };

  try {
    await prisma.auditLog.create({
      data: {
        action: 'prechart.review',
        tenantId: user.tenant.id,
        userId: user.id,
        metadata: { appointmentId },
      },
    });
  } catch (error) {
    console.warn('[prechart] falha ao auditar revisão:', error);
  }
  revalidatePath('/painel/agenda');
  revalidatePath('/painel/agenda/agendamentos');
  return { ok: true, message: 'Pré-prontuário revisado.' };
}
