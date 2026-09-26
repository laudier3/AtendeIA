'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@smartatende/database';
import {
  availabilitySaveSchema,
  availabilityWindowsSchema,
  uuidSchema,
} from '@smartatende/validation';

import { cancelAppointment, saveAvailabilityWindows } from '@/lib/agenda/scheduling-core';
import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';

/**
 * Server Actions da agenda (grade semanal + agendamentos). Permissão
 * revalidada no SERVIDOR e tenant sempre da sessão — o client nunca
 * informa escopo (spec: nunca confiar no frontend para autorização).
 */

export type AvailabilityState = {
  errors?: { windowsJson?: string[] };
  message?: string;
  /** true = mensagem de sucesso (o form escolhe o tom do banner). */
  ok?: boolean;
};

const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

export async function saveAvailabilityAction(
  _prevState: AvailabilityState,
  formData: FormData,
): Promise<AvailabilityState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = availabilitySaveSchema.safeParse({ windowsJson: formData.get('windowsJson') });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  // Grade serializada pelo client — valida cada janela com o schema
  // (dias 0–6, horários alinhados aos 30 min, início antes do fim).
  let windows: z.infer<typeof availabilityWindowsSchema>;
  try {
    const raw: unknown = JSON.parse(parsed.data.windowsJson);
    const list = availabilityWindowsSchema.safeParse(raw);
    if (!list.success) {
      return {
        errors: {
          windowsJson: [
            'Revise a grade: dias de domingo (0) a sábado (6) e horários alinhados aos 30 minutos.',
          ],
        },
      };
    }
    windows = list.data;
  } catch {
    return { errors: { windowsJson: ['Grade inválida. Recarregue a página.'] } };
  }

  try {
    await saveAvailabilityWindows(user.tenant.id, windows);
    await prisma.auditLog.create({
      data: { action: 'agenda.update', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[painel] falha ao salvar grade da agenda:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda');
  return { ok: true, message: 'Grade salva. A IA já oferece esses horários no atendimento.' };
}

export type AppointmentCancelState = {
  message?: string;
  /** true = cancelado (o RSC revalidado remove a linha da lista). */
  ok?: boolean;
};

export async function cancelAppointmentAction(
  _prevState: AppointmentCancelState,
  formData: FormData,
): Promise<AppointmentCancelState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para cancelar agendamentos.' };
  }

  const id = String(formData.get('appointmentId') ?? '');
  if (!uuidSchema.safeParse(id).success) {
    return { message: 'Agendamento inválido.' };
  }

  // cancelAppointment audita (appointment.cancel) e apaga a notificação.
  const deleted = await cancelAppointment(user.tenant.id, id);
  if (!deleted) return { message: 'Agendamento não encontrado.' };

  revalidatePath('/painel/agenda');
  return { ok: true, message: 'Agendamento cancelado e o horário liberado.' };
}
