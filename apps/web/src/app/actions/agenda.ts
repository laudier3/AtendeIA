'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@smartatende/database';
import {
  availabilitySaveSchema,
  availabilityWindowsSchema,
  uuidSchema,
} from '@smartatende/validation';

import {
  bookAppointment,
  cancelAppointment,
  saveAvailabilityWindows,
  saveProfessionalWindows,
} from '@/lib/agenda/scheduling-core';
import {
  createProfessional,
  createProfessionalBlock,
  deleteProfessionalBlock,
  ProfessionalBlockError,
  ProfessionalLimitReachedError,
  ProfessionalNameTakenError,
  updateProfessional,
} from '@/lib/agenda/professionals';
import { NoActiveSubscriptionError } from '@/lib/subscription-core';
import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';

/**
 * Server Actions da agenda (grade semanal + profissionais + agendamentos).
 * Permissão revalidada no SERVIDOR e tenant sempre da sessão — o client
 * nunca informa escopo (spec: nunca confiar no frontend para autorização).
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

// ─── Profissionais (Feature 5) ─────────────────────────────────────
// Toda operação estrutural (grade própria, cadastro/edição, bloqueios)
// exige canManageTenant. Agendamento manual é operacional: qualquer
// membro autenticado do tenant pode marcar — mas SEMPRE escopado pelo
// tenantId da sessão (o client nunca informa escopo).

export type ProfessionalActionState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  ok?: boolean;
};

const PROFESSIONAL_PERMISSION_MESSAGE =
  'Seu perfil não tem permissão para gerenciar profissionais.';

const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (use AAAA-MM-DD).');
/** Vazio = dia inteiro; senão número de minutos (0–1440). */
const optionalMinutesSchema = z.string().refine(
  (value) => {
    if (value === '') return true;
    return /^\d+$/.test(value) && Number(value) >= 0 && Number(value) <= 1440;
  },
  { message: 'Horário inválido (minutos de 0 a 1440).' },
);

/** Lista de UUIDs serializada pelo client (checkboxes de serviços).
 * null → não mexer; '' → limpar; '[...]' → substituir. */
function parseUuidListOrKeep(raw: FormDataEntryValue | null): string[] | undefined | 'invalid' {
  if (raw === null) return undefined;
  if (String(raw).trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) return 'invalid';
    for (const item of parsed) {
      if (typeof item !== 'string' || !uuidSchema.safeParse(item).success) return 'invalid';
    }
    return parsed as string[];
  } catch {
    return 'invalid';
  }
}

const professionalCreateSchema = z.object({
  name: z.string().trim().min(1, 'Informe o nome.').max(80, 'Nome muito longo (máx. 80).'),
  role: z.string().trim().max(80, 'Cargo muito longo (máx. 80).').optional(),
});

export async function createProfessionalAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PROFESSIONAL_PERMISSION_MESSAGE };

  const parsed = professionalCreateSchema.safeParse({
    name: formData.get('name'),
    role: formData.get('role') ?? '',
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  const serviceIds = parseUuidListOrKeep(formData.get('serviceIdsJson'));
  if (serviceIds === 'invalid') return { message: 'Serviços inválidos. Recarregue a página.' };

  try {
    // Limite do plano (ativos) e assinatura são verificados na lib —
    // erros de negócio viram mensagem amigável, o resto é logado.
    await createProfessional(user.tenant.id, {
      name: parsed.data.name,
      ...(parsed.data.role ? { role: parsed.data.role } : {}),
      ...(serviceIds ? { serviceIds } : {}),
    });
    await prisma.auditLog.create({
      data: { action: 'agenda.professional.create', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    if (
      error instanceof ProfessionalLimitReachedError ||
      error instanceof NoActiveSubscriptionError ||
      error instanceof ProfessionalNameTakenError
    ) {
      return { message: error.message };
    }
    console.error('[painel] falha ao cadastrar profissional:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda');
  return { ok: true, message: 'Profissional cadastrado.' };
}

const professionalUpdateSchema = z.object({
  professionalId: uuidSchema,
  name: z
    .string()
    .trim()
    .min(1, 'Informe o nome.')
    .max(80, 'Nome muito longo (máx. 80).')
    .optional(),
  role: z.string().trim().max(80, 'Cargo muito longo (máx. 80).').optional(),
  active: z.enum(['true', 'false']).optional(),
});

export async function updateProfessionalAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PROFESSIONAL_PERMISSION_MESSAGE };

  const parsed = professionalUpdateSchema.safeParse({
    professionalId: formData.get('professionalId'),
    name: formData.get('name') ?? undefined,
    role: formData.get('role') ?? undefined,
    active: formData.get('active') ?? undefined,
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  const serviceIds = parseUuidListOrKeep(formData.get('serviceIdsJson'));
  if (serviceIds === 'invalid') return { message: 'Serviços inválidos. Recarregue a página.' };

  try {
    const updated = await updateProfessional(user.tenant.id, parsed.data.professionalId, {
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.role !== undefined
        ? { role: parsed.data.role === '' ? null : parsed.data.role }
        : {}),
      ...(parsed.data.active !== undefined ? { active: parsed.data.active === 'true' } : {}),
      ...(serviceIds !== undefined ? { serviceIds } : {}),
    });
    if (updated === null) return { message: 'Profissional não encontrado.' };
    await prisma.auditLog.create({
      data: { action: 'agenda.professional.update', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    if (error instanceof ProfessionalNameTakenError) return { message: error.message };
    console.error('[painel] falha ao editar profissional:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda');
  return { ok: true, message: 'Profissional atualizado.' };
}

/** Grade de UM profissional (mesma validação da grade geral). */
export async function saveProfessionalWindowsAction(
  _prevState: AvailabilityState,
  formData: FormData,
): Promise<AvailabilityState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PROFESSIONAL_PERMISSION_MESSAGE };

  const professionalId = String(formData.get('professionalId') ?? '');
  if (!uuidSchema.safeParse(professionalId).success) {
    return { message: 'Profissional inválido.' };
  }

  const parsed = availabilitySaveSchema.safeParse({ windowsJson: formData.get('windowsJson') });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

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
    await saveProfessionalWindows(user.tenant.id, professionalId, windows);
    await prisma.auditLog.create({
      data: { action: 'agenda.professional.windows', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[painel] falha ao salvar grade do profissional:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda');
  return { ok: true, message: 'Grade do profissional salva.' };
}

const professionalBlockSchema = z.object({
  professionalId: uuidSchema,
  date: dateOnlySchema,
  startMinutes: optionalMinutesSchema,
  endMinutes: optionalMinutesSchema,
  reason: z.string().trim().max(200, 'Motivo muito longo (máx. 200).').optional(),
});

export async function saveProfessionalBlockAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PROFESSIONAL_PERMISSION_MESSAGE };

  const parsed = professionalBlockSchema.safeParse({
    professionalId: formData.get('professionalId'),
    date: formData.get('date'),
    startMinutes: String(formData.get('startMinutes') ?? ''),
    endMinutes: String(formData.get('endMinutes') ?? ''),
    reason: formData.get('reason') ?? '',
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  try {
    // A lib recusa bloqueio que invalidaria agendamento já marcado.
    await createProfessionalBlock(user.tenant.id, parsed.data.professionalId, {
      date: parsed.data.date,
      startMinutes: parsed.data.startMinutes === '' ? null : Number(parsed.data.startMinutes),
      endMinutes: parsed.data.endMinutes === '' ? null : Number(parsed.data.endMinutes),
      ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
    });
    await prisma.auditLog.create({
      data: {
        action: 'agenda.professional.block.create',
        userId: user.id,
        tenantId: user.tenant.id,
      },
    });
  } catch (error) {
    if (error instanceof ProfessionalBlockError) return { message: error.message };
    console.error('[painel] falha ao bloquear horário do profissional:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda');
  return { ok: true, message: 'Bloqueio salvo.' };
}

export async function deleteProfessionalBlockAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PROFESSIONAL_PERMISSION_MESSAGE };

  const professionalId = String(formData.get('professionalId') ?? '');
  const blockId = String(formData.get('blockId') ?? '');
  if (!uuidSchema.safeParse(professionalId).success || !uuidSchema.safeParse(blockId).success) {
    return { message: 'Bloqueio inválido.' };
  }

  const deleted = await deleteProfessionalBlock(user.tenant.id, professionalId, blockId);
  if (!deleted) return { message: 'Bloqueio não encontrado.' };

  await prisma.auditLog.create({
    data: { action: 'agenda.professional.block.delete', userId: user.id, tenantId: user.tenant.id },
  });
  revalidatePath('/painel/agenda');
  return { ok: true, message: 'Bloqueio removido.' };
}

export type BookAppointmentState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  ok?: boolean;
};

const bookAppointmentSchema = z.object({
  date: dateOnlySchema,
  time: z.string().regex(/^\d{2}:\d{2}$/, 'Horário inválido (use HH:MM).'),
  clientName: z.string().trim().max(80, 'Nome muito longo (máx. 80).').optional(),
  serviceId: uuidSchema.optional(),
  professionalId: uuidSchema.optional(),
});

/** Agendamento manual no painel — qualquer membro do tenant. As regras de
 * negócio (grade, bloqueios, vínculo de serviço, corrida de slot) ficam na
 * lib; aqui só se valida formato e escopo (serviço do tenant — anti-IDOR). */
export async function bookAppointmentAction(
  _prevState: BookAppointmentState,
  formData: FormData,
): Promise<BookAppointmentState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };

  const parsed = bookAppointmentSchema.safeParse({
    date: formData.get('date'),
    time: formData.get('time'),
    clientName: formData.get('clientName') ?? undefined,
    serviceId: formData.get('serviceId') || undefined,
    professionalId: formData.get('professionalId') || undefined,
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  let serviceName: string | undefined;
  if (parsed.data.serviceId) {
    const service = await prisma.service.findFirst({
      where: { id: parsed.data.serviceId, tenantId: user.tenant.id },
      select: { id: true, name: true },
    });
    if (!service) return { message: 'Serviço inválido.' };
    serviceName = service.name;
  }

  const result = await bookAppointment(user.tenant.id, {
    date: parsed.data.date,
    time: parsed.data.time,
    ...(parsed.data.clientName ? { clientName: parsed.data.clientName } : {}),
    ...(parsed.data.serviceId ? { serviceId: parsed.data.serviceId } : {}),
    ...(serviceName ? { serviceName } : {}),
    ...(parsed.data.professionalId ? { professionalId: parsed.data.professionalId } : {}),
  });
  if (!result.ok) {
    // Mensagens da lib são frases do fluxo de IA ("essa data já passou") —
    // ajusta só a primeira letra para o banner do painel.
    return { message: result.error.charAt(0).toUpperCase() + result.error.slice(1) };
  }

  revalidatePath('/painel/agenda');
  return { ok: true, message: `Agendado para ${result.date} às ${result.time}.` };
}
