'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { prisma } from '@smartatende/database';
import {
  availabilitySaveSchema,
  availabilityWindowsSchema,
  dateOnlySchema,
  uuidSchema,
} from '@smartatende/validation';

import {
  bookAppointment,
  cancelAppointment,
  rescheduleAppointment,
  saveAgendaSettings,
  saveAvailabilityWindows,
  saveProfessionalWindows,
  updateAppointmentStatus,
} from '@/lib/agenda/scheduling-core';
import {
  createProfessional,
  createProfessionalBlock,
  createTenantBlock,
  deleteProfessionalBlock,
  deleteTenantBlock,
  ProfessionalBlockError,
  ProfessionalLimitReachedError,
  ProfessionalNameTakenError,
  TenantBlockError,
  updateProfessional,
  type ProfessionalServiceLinkInput,
} from '@/lib/agenda/professionals';
import { validateProfessionalPhotoPair } from '@/lib/agenda/professional-photos';
import { requestEvaluation } from '@/lib/evaluations/eval-request';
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

  revalidatePath('/painel/agenda', 'layout');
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

  // cancelAppointment audita (appointment.cancel), apaga a notificação e
  // faz cancelamento SUAVE (a linha fica com status CANCELLED no histórico).
  const deleted = await cancelAppointment(user.tenant.id, id, {
    actorUserId: user.id,
    actorSource: 'Painel',
  });
  if (!deleted) return { message: 'Agendamento não encontrado.' };

  revalidatePath('/painel/agenda', 'layout');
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

/** Vazio = dia inteiro; senão número de minutos (0–1440). */
const optionalMinutesSchema = z.string().refine(
  (value) => {
    if (value === '') return true;
    return /^\d+$/.test(value) && Number(value) >= 0 && Number(value) <= 1440;
  },
  { message: 'Horário inválido (minutos de 0 a 1440).' },
);

/** Vínculos de serviço serializados pelo client (procedimentos com
 * overrides — Fase 12). null → não mexer; '' → limpar; '[...]' →
 * substituir o conjunto. */
const serviceLinkJsonSchema = z.object({
  serviceId: uuidSchema,
  durationMinutes: z
    .number()
    .int()
    .min(30, 'Duração precisa ser de 30 a 720 minutos.')
    .max(720, 'Duração precisa ser de 30 a 720 minutos.')
    .refine((value) => value % 30 === 0, { message: 'Duração múltipla de 30.' })
    .nullable()
    .optional(),
  gapMinutes: z.number().int().min(0).max(240).nullable().optional(),
  priceCents: z.number().int().min(0).max(10000000).nullable().optional(),
  available: z.boolean().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

function parseServiceLinksOrKeep(
  raw: FormDataEntryValue | null,
): ProfessionalServiceLinkInput[] | undefined | 'invalid' {
  if (raw === null) return undefined;
  if (String(raw).trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(String(raw));
    if (!Array.isArray(parsed) || parsed.length > 100) return 'invalid';
    const result: ProfessionalServiceLinkInput[] = [];
    for (const item of parsed) {
      const link = serviceLinkJsonSchema.safeParse(item);
      if (!link.success) return 'invalid';
      const data = link.data;
      result.push({
        serviceId: data.serviceId,
        ...(data.durationMinutes !== undefined ? { durationMinutes: data.durationMinutes } : {}),
        ...(data.gapMinutes !== undefined ? { gapMinutes: data.gapMinutes } : {}),
        ...(data.priceCents !== undefined ? { priceCents: data.priceCents } : {}),
        ...(data.available !== undefined ? { available: data.available } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.notes !== undefined ? { notes: data.notes } : {}),
      });
    }
    return result;
  } catch {
    return 'invalid';
  }
}

/** Texto opcional curto (avatar/descrição/observações). '' = null na lib. */
const optionalTextField = (max: number, label: string) =>
  z.string().trim().max(max, `${label} muito longo (máx. ${max}).`).optional();

/** Duração de atendimento: 30–720, múltiplo de 30 (grade de 30 min). */
const durationMinutesSchema = z
  .string()
  .refine((value) => value !== '' && /^\d+$/.test(value), { message: 'Duração inválida.' })
  .transform(Number)
  .refine((value) => value >= 30 && value <= 720, {
    message: 'Duração precisa ser de 30 a 720 minutos.',
  })
  .refine((value) => value % 30 === 0, {
    message: 'Duração precisa ser múltipla de 30 minutos.',
  });

/** Intervalo entre atendimentos: 0–240 min. */
const gapMinutesSchema = z
  .string()
  .refine((value) => value !== '' && /^\d+$/.test(value), { message: 'Intervalo inválido.' })
  .transform(Number)
  .refine((value) => value >= 0 && value <= 240, {
    message: 'Intervalo precisa ser de 0 a 240 minutos.',
  });

/** Duração/intervalo OPCIONAIS (vazio = usa a configuração da agenda). */
function parseOptionalNumber(
  raw: FormDataEntryValue | null,
  schema: typeof durationMinutesSchema | typeof gapMinutesSchema,
): number | undefined | 'invalid' {
  if (raw === null) return undefined;
  if (String(raw).trim() === '') return undefined;
  const parsed = schema.safeParse(String(raw));
  if (!parsed.success) return 'invalid';
  return parsed.data;
}

const professionalCreateSchema = z.object({
  name: z.string().trim().min(1, 'Informe o nome.').max(80, 'Nome muito longo (máx. 80).'),
  role: z.string().trim().max(80, 'Cargo muito longo (máx. 80).').optional(),
  avatarUrl: z.string().trim().max(500, 'URL da foto muito longa (máx. 500).').optional(),
  // 'url' | 'upload' | '' — o pareamento (url, tipo) é validado na action
  // (upload só aceita caminho interno DO TENANT; link passa pela regra https).
  avatarType: z.enum(['url', 'upload', '']).optional(),
  description: z.string().trim().max(1000, 'Apresentação muito longa (máx. 1000).').optional(),
  phone: z
    .string()
    .trim()
    .max(30, 'Telefone muito longo (máx. 30).')
    .refine((value) => value === '' || /^\d{10,11}$/.test(value.replace(/\D/g, '')), {
      message: 'Telefone inválido — use o DDD, ex.: (11) 99999-8888.',
    })
    .optional(),
  email: z
    .string()
    .trim()
    .refine((value) => value === '' || z.string().email().safeParse(value).success, {
      message: 'E-mail inválido.',
    })
    .max(120)
    .optional(),
  internalNotes: optionalTextField(1000, 'Observações internas'),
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
    avatarUrl: formData.get('avatarUrl') ?? '',
    avatarType: formData.get('avatarType') ?? '',
    description: formData.get('description') ?? '',
    phone: formData.get('phone') ?? '',
    email: formData.get('email') ?? '',
    internalNotes: formData.get('internalNotes') ?? '',
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  // Foto: pareamento url↔tipo validado no servidor (o client nunca
  // decide sozinho o que é uma foto interna válida).
  const photoError = validateProfessionalPhotoPair(
    parsed.data.avatarUrl,
    parsed.data.avatarType,
    user.tenant.id,
  );
  if (photoError) return { message: photoError, errors: { avatarUrl: [photoError] } };

  const serviceLinks = parseServiceLinksOrKeep(formData.get('serviceLinksJson'));
  if (serviceLinks === 'invalid')
    return { message: 'Procedimentos inválidos. Recarregue a página.' };
  const defaultDuration = parseOptionalNumber(
    formData.get('defaultDurationMinutes'),
    durationMinutesSchema,
  );
  if (defaultDuration === 'invalid')
    return { errors: { defaultDurationMinutes: ['Duração precisa ser múltipla de 30 (30–720).'] } };
  const gap = parseOptionalNumber(formData.get('gapMinutes'), gapMinutesSchema);
  if (gap === 'invalid')
    return { errors: { gapMinutes: ['Intervalo precisa ser de 0 a 240 minutos.'] } };

  try {
    // Limite do plano (ativos) e assinatura são verificados na lib —
    // erros de negócio viram mensagem amigável, o resto é logado.
    await createProfessional(user.tenant.id, {
      name: parsed.data.name,
      ...(parsed.data.role ? { role: parsed.data.role } : {}),
      ...(parsed.data.avatarUrl ? { avatarUrl: parsed.data.avatarUrl } : {}),
      ...(parsed.data.avatarType === 'url' || parsed.data.avatarType === 'upload'
        ? { avatarType: parsed.data.avatarType === 'url' ? 'URL' : 'UPLOAD' }
        : {}),
      ...(parsed.data.description ? { description: parsed.data.description } : {}),
      ...(parsed.data.phone ? { phone: parsed.data.phone } : {}),
      ...(parsed.data.email ? { email: parsed.data.email } : {}),
      ...(parsed.data.internalNotes ? { internalNotes: parsed.data.internalNotes } : {}),
      ...(defaultDuration !== undefined ? { defaultDurationMinutes: defaultDuration } : {}),
      ...(gap !== undefined ? { gapMinutes: gap } : {}),
      ...(serviceLinks ? { serviceLinks } : {}),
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

  revalidatePath('/painel/agenda', 'layout');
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
  avatarUrl: z.string().trim().max(500, 'URL da foto muito longa (máx. 500).').optional(),
  avatarType: z.enum(['url', 'upload', '']).optional(),
  description: z.string().trim().max(1000, 'Apresentação muito longa (máx. 1000).').optional(),
  phone: z
    .string()
    .trim()
    .max(30, 'Telefone muito longo (máx. 30).')
    .refine((value) => value === '' || /^\d{10,11}$/.test(value.replace(/\D/g, '')), {
      message: 'Telefone inválido — use o DDD, ex.: (11) 99999-8888.',
    })
    .optional(),
  email: z
    .string()
    .trim()
    .refine((value) => value === '' || z.string().email().safeParse(value).success, {
      message: 'E-mail inválido.',
    })
    .max(120)
    .optional(),
  internalNotes: optionalTextField(1000, 'Observações internas'),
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
    avatarUrl: formData.get('avatarUrl') ?? undefined,
    avatarType: formData.get('avatarType') ?? '',
    description: formData.get('description') ?? undefined,
    phone: formData.get('phone') ?? undefined,
    email: formData.get('email') ?? undefined,
    internalNotes: formData.get('internalNotes') ?? undefined,
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  // Foto: pareamento url↔tipo validado no servidor.
  const photoError = validateProfessionalPhotoPair(
    parsed.data.avatarUrl,
    parsed.data.avatarType,
    user.tenant.id,
  );
  if (photoError) return { message: photoError, errors: { avatarUrl: [photoError] } };

  const serviceLinks = parseServiceLinksOrKeep(formData.get('serviceLinksJson'));
  if (serviceLinks === 'invalid')
    return { message: 'Procedimentos inválidos. Recarregue a página.' };
  const defaultDuration = parseOptionalNumber(
    formData.get('defaultDurationMinutes'),
    durationMinutesSchema,
  );
  if (defaultDuration === 'invalid')
    return { errors: { defaultDurationMinutes: ['Duração precisa ser múltipla de 30 (30–720).'] } };
  const gap = parseOptionalNumber(formData.get('gapMinutes'), gapMinutesSchema);
  if (gap === 'invalid')
    return { errors: { gapMinutes: ['Intervalo precisa ser de 0 a 240 minutos.'] } };

  try {
    const updated = await updateProfessional(user.tenant.id, parsed.data.professionalId, {
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.role !== undefined
        ? { role: parsed.data.role === '' ? null : parsed.data.role }
        : {}),
      ...(parsed.data.active !== undefined ? { active: parsed.data.active === 'true' } : {}),
      ...(parsed.data.avatarUrl !== undefined ? { avatarUrl: parsed.data.avatarUrl } : {}),
      // O widget de foto sempre envia o par (url, tipo): '' remove, e o
      // tipo acompanha a remoção (a lib normaliza vazio → null). Só mexe
      // no tipo quando a URL veio junto — formulários que NÃO são de foto
      // (ativar/desativar) não podem zerar o tipo de uma foto existente.
      ...(parsed.data.avatarType !== undefined && parsed.data.avatarUrl !== undefined
        ? {
            avatarType:
              parsed.data.avatarType === 'upload'
                ? 'UPLOAD'
                : parsed.data.avatarType === 'url'
                  ? 'URL'
                  : null,
          }
        : {}),
      ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
      ...(parsed.data.phone !== undefined ? { phone: parsed.data.phone } : {}),
      ...(parsed.data.email !== undefined ? { email: parsed.data.email } : {}),
      ...(parsed.data.internalNotes !== undefined
        ? { internalNotes: parsed.data.internalNotes }
        : {}),
      ...(defaultDuration !== undefined ? { defaultDurationMinutes: defaultDuration } : {}),
      ...(gap !== undefined ? { gapMinutes: gap } : {}),
      ...(serviceLinks !== undefined ? { serviceLinks } : {}),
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

  revalidatePath('/painel/agenda', 'layout');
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

  revalidatePath('/painel/agenda', 'layout');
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

  revalidatePath('/painel/agenda', 'layout');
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
  revalidatePath('/painel/agenda', 'layout');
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
  /** Vínculo com um contato EXISTENTE do tenant (cliente conhecido). */
  contactId: uuidSchema.optional(),
  clientPhone: z.string().trim().max(30, 'Telefone muito longo (máx. 30).').optional(),
  status: z.enum(['PENDING', 'CONFIRMED']).optional(),
  internalNotes: optionalTextField(1000, 'Observações internas'),
});

/** Agendamento manual no painel — qualquer membro do tenant. As regras de
 * negócio (grade, bloqueios, vínculo de serviço, corrida de slot) ficam na
 * lib; aqui só se valida formato e escopo (serviço/contato do tenant —
 * anti-IDOR). */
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
    contactId: formData.get('contactId') || undefined,
    clientPhone: formData.get('clientPhone') ?? undefined,
    status: formData.get('status') || undefined,
    internalNotes: formData.get('internalNotes') ?? undefined,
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

  // Contato existente tem que ser DO tenant (anti-IDOR — id de outro
  // tenant é descartado e o agendamento segue sem vínculo).
  if (parsed.data.contactId) {
    const contact = await prisma.contact.findFirst({
      where: { id: parsed.data.contactId, tenantId: user.tenant.id },
      select: { id: true, name: true },
    });
    if (!contact) return { message: 'Contato inválido.' };
  }

  const duration = parseOptionalNumber(formData.get('durationMinutes'), durationMinutesSchema);
  if (duration === 'invalid') {
    return { errors: { durationMinutes: ['Duração precisa ser múltipla de 30 (30–720).'] } };
  }

  const result = await bookAppointment(user.tenant.id, {
    date: parsed.data.date,
    time: parsed.data.time,
    origin: 'PANEL',
    ...(parsed.data.clientName ? { clientName: parsed.data.clientName } : {}),
    ...(parsed.data.serviceId ? { serviceId: parsed.data.serviceId } : {}),
    ...(serviceName ? { serviceName } : {}),
    ...(parsed.data.professionalId ? { professionalId: parsed.data.professionalId } : {}),
    ...(parsed.data.contactId ? { contactId: parsed.data.contactId } : {}),
    ...(parsed.data.clientPhone ? { clientPhone: parsed.data.clientPhone } : {}),
    ...(parsed.data.status ? { status: parsed.data.status } : {}),
    ...(parsed.data.internalNotes ? { internalNotes: parsed.data.internalNotes } : {}),
    ...(duration !== undefined ? { durationMinutes: duration } : {}),
    createdById: user.id,
  });
  if (!result.ok) {
    // Mensagens da lib são frases do fluxo de IA ("essa data já passou") —
    // ajusta só a primeira letra para o banner do painel.
    return { message: result.error.charAt(0).toUpperCase() + result.error.slice(1) };
  }

  revalidatePath('/painel/agenda', 'layout');
  const pendingSuffix = parsed.data.status === 'PENDING' ? ' (aguardando confirmação)' : '';
  return { ok: true, message: `Agendado para ${result.date} às ${result.time}${pendingSuffix}.` };
}

const rescheduleSchema = z.object({
  appointmentId: uuidSchema,
  newDate: dateOnlySchema,
  newTime: z.string().regex(/^\d{2}:\d{2}$/, 'Horário inválido (use HH:MM).'),
});

/** Remarcação no painel — atômica na lib (novo slot validado e criado na
 * mesma transação que cancela o antigo; falha deixa o original intacto). */
export async function rescheduleAppointmentAction(
  _prevState: BookAppointmentState,
  formData: FormData,
): Promise<BookAppointmentState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para remarcar agendamentos.' };
  }

  const parsed = rescheduleSchema.safeParse({
    appointmentId: formData.get('appointmentId'),
    newDate: formData.get('newDate'),
    newTime: formData.get('newTime'),
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  const result = await rescheduleAppointment(
    user.tenant.id,
    parsed.data.appointmentId,
    parsed.data.newDate,
    parsed.data.newTime,
    { actorUserId: user.id, actorSource: 'Painel' },
  );
  if (!result.ok) {
    return { message: result.error.charAt(0).toUpperCase() + result.error.slice(1) };
  }

  revalidatePath('/painel/agenda', 'layout');
  return { ok: true, message: `Remarcado para ${result.date} às ${result.time}.` };
}

const statusUpdateSchema = z.object({
  appointmentId: uuidSchema,
  status: z.enum(['PENDING', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW']),
});

/** Transição de status no painel (CANCELLED é terminal: só via
 * cancelamento). Histórico STATUS_CHANGED registra de→para e quem mudou. */
export async function updateAppointmentStatusAction(
  _prevState: BookAppointmentState,
  formData: FormData,
): Promise<BookAppointmentState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar agendamentos.' };
  }

  const parsed = statusUpdateSchema.safeParse({
    appointmentId: formData.get('appointmentId'),
    status: formData.get('status'),
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  const result = await updateAppointmentStatus(
    user.tenant.id,
    parsed.data.appointmentId,
    parsed.data.status,
    { actorUserId: user.id, actorSource: 'Painel' },
  );
  if (!result.ok) {
    return { message: result.error.charAt(0).toUpperCase() + result.error.slice(1) };
  }

  // Serviço CONCLUÍDO → avaliação pós-serviço (appt:<id>:service),
  // idempotente e desligável nas configurações. Só quando o agendamento
  // tem conversa vinculada (a pergunta precisa de um canal para sair);
  // sem conversa não há convite — a nota nunca é inventada.
  if (result.changed && parsed.data.status === 'COMPLETED') {
    try {
      const appointment = await prisma.appointment.findFirst({
        where: { id: parsed.data.appointmentId, tenantId: user.tenant.id },
        select: {
          id: true,
          conversationId: true,
          contactId: true,
          professionalId: true,
          serviceId: true,
        },
      });
      if (appointment?.conversationId) {
        await requestEvaluation({
          tenantId: user.tenant.id,
          type: 'SERVICE',
          channel: 'WHATSAPP',
          conversationId: appointment.conversationId,
          appointmentId: appointment.id,
          contactId: appointment.contactId,
          professionalId: appointment.professionalId,
          serviceId: appointment.serviceId,
        });
      }
    } catch (error) {
      console.warn('[agenda] falha ao solicitar avaliação pós-serviço:', error);
    }
  }

  revalidatePath('/painel/agenda', 'layout');
  if (!result.changed) return { ok: true, message: 'Status já era esse.' };
  return { ok: true, message: 'Status atualizado.' };
}

// ─── Configurações da agenda (regras globais) ──────────────────────

export type AgendaSettingsState = {
  errors?: Record<string, string[] | undefined>;
  message?: string;
  ok?: boolean;
};

/** Minutos antes do horário para lembrete: vazio/0 = desligado. */
const reminderMinutesSchema = z
  .string()
  .refine((value) => value.trim() === '' || /^\d+$/.test(value.trim()), {
    message: 'Valor de lembrete inválido.',
  })
  .transform((value) => {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const minutes = Number(trimmed);
    return minutes === 0 ? null : minutes;
  })
  .refine((value) => value === null || (value >= 5 && value <= 10080), {
    message: 'O lembrete precisa ser de 5 minutos a 7 dias antes (0 = desligado).',
  });

const agendaSettingsSchema = z.object({
  defaultDurationMinutes: durationMinutesSchema,
  defaultGapMinutes: gapMinutesSchema,
  minLeadMinutes: z
    .string()
    .refine((value) => value !== '' && /^\d+$/.test(value), { message: 'Antecedência inválida.' })
    .transform(Number)
    .refine((value) => value >= 0 && value <= 2880, {
      message: 'Antecedência precisa ser de 0 a 2880 minutos.',
    }),
  maxDaysAhead: z
    .string()
    .refine((value) => value !== '' && /^\d+$/.test(value), { message: 'Horizonte inválido.' })
    .transform(Number)
    .refine((value) => value >= 0 && value <= 365, {
      message: 'Horizonte precisa ser de 0 a 365 dias (0 = ilimitado).',
    }),
  requireClientConfirmation: z.enum(['true', 'false']),
  aiCanCancel: z.enum(['true', 'false']),
  aiCanReschedule: z.enum(['true', 'false']),
  aiAutoAssignProfessional: z.enum(['true', 'false']),
  cancellationPolicy: optionalTextField(2000, 'Política de cancelamento'),
  confirmationMessage: optionalTextField(1000, 'Mensagem de confirmação'),
  cancellationMessage: optionalTextField(1000, 'Mensagem de cancelamento'),
  reminderBeforeMinutes1: reminderMinutesSchema,
  reminderBeforeMinutes2: reminderMinutesSchema,
});

/** Configurações da agenda do tenant (regras globais + permissões da IA). */
export async function saveAgendaSettingsAction(
  _prevState: AgendaSettingsState,
  formData: FormData,
): Promise<AgendaSettingsState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Seu perfil não tem permissão para alterar configurações.' };
  }

  const parsed = agendaSettingsSchema.safeParse({
    defaultDurationMinutes: String(formData.get('defaultDurationMinutes') ?? ''),
    defaultGapMinutes: String(formData.get('defaultGapMinutes') ?? ''),
    minLeadMinutes: String(formData.get('minLeadMinutes') ?? ''),
    maxDaysAhead: String(formData.get('maxDaysAhead') ?? ''),
    requireClientConfirmation: String(formData.get('requireClientConfirmation') ?? 'false'),
    aiCanCancel: String(formData.get('aiCanCancel') ?? 'true'),
    aiCanReschedule: String(formData.get('aiCanReschedule') ?? 'true'),
    aiAutoAssignProfessional: String(formData.get('aiAutoAssignProfessional') ?? 'true'),
    cancellationPolicy: formData.get('cancellationPolicy') ?? '',
    confirmationMessage: formData.get('confirmationMessage') ?? '',
    cancellationMessage: formData.get('cancellationMessage') ?? '',
    reminderBeforeMinutes1: String(formData.get('reminderBeforeMinutes1') ?? ''),
    reminderBeforeMinutes2: String(formData.get('reminderBeforeMinutes2') ?? ''),
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  try {
    await saveAgendaSettings(
      user.tenant.id,
      {
        defaultDurationMinutes: parsed.data.defaultDurationMinutes,
        defaultGapMinutes: parsed.data.defaultGapMinutes,
        minLeadMinutes: parsed.data.minLeadMinutes,
        maxDaysAhead: parsed.data.maxDaysAhead,
        requireClientConfirmation: parsed.data.requireClientConfirmation === 'true',
        aiCanCancel: parsed.data.aiCanCancel === 'true',
        aiCanReschedule: parsed.data.aiCanReschedule === 'true',
        aiAutoAssignProfessional: parsed.data.aiAutoAssignProfessional === 'true',
        cancellationPolicy: parsed.data.cancellationPolicy ?? null,
        confirmationMessage: parsed.data.confirmationMessage ?? null,
        cancellationMessage: parsed.data.cancellationMessage ?? null,
        reminderBeforeMinutes1: parsed.data.reminderBeforeMinutes1,
        reminderBeforeMinutes2: parsed.data.reminderBeforeMinutes2,
      },
      user.id,
    );
    await prisma.auditLog.create({
      data: { action: 'agenda.settings.update', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    console.error('[painel] falha ao salvar configurações da agenda:', error);
    return { ok: false, message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda', 'layout');
  return { ok: true, message: 'Configurações da agenda salvas.' };
}

// ─── Bloqueios da EMPRESA (feriados — valem para todos) ────────────

const tenantBlockSchema = z.object({
  date: dateOnlySchema,
  startMinutes: optionalMinutesSchema,
  endMinutes: optionalMinutesSchema,
  reason: z.string().trim().max(200, 'Motivo muito longo (máx. 200).').optional(),
});

export async function saveTenantBlockAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PROFESSIONAL_PERMISSION_MESSAGE };

  const parsed = tenantBlockSchema.safeParse({
    date: formData.get('date'),
    startMinutes: String(formData.get('startMinutes') ?? ''),
    endMinutes: String(formData.get('endMinutes') ?? ''),
    reason: formData.get('reason') ?? '',
  });
  if (!parsed.success) return { errors: parsed.error.flatten().fieldErrors };

  try {
    // A lib recusa bloqueio que invalidaria agendamento já marcado.
    await createTenantBlock(user.tenant.id, {
      date: parsed.data.date,
      startMinutes: parsed.data.startMinutes === '' ? null : Number(parsed.data.startMinutes),
      endMinutes: parsed.data.endMinutes === '' ? null : Number(parsed.data.endMinutes),
      ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
    });
    await prisma.auditLog.create({
      data: { action: 'agenda.tenant.block.create', userId: user.id, tenantId: user.tenant.id },
    });
  } catch (error) {
    if (error instanceof TenantBlockError) return { message: error.message };
    console.error('[painel] falha ao bloquear horário da empresa:', error);
    return { message: GENERIC_SAVE_ERROR };
  }

  revalidatePath('/painel/agenda', 'layout');
  return { ok: true, message: 'Bloqueio salvo.' };
}

export async function deleteTenantBlockAction(
  _prevState: ProfessionalActionState,
  formData: FormData,
): Promise<ProfessionalActionState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) return { message: PROFESSIONAL_PERMISSION_MESSAGE };

  const blockId = String(formData.get('blockId') ?? '');
  if (!uuidSchema.safeParse(blockId).success) return { message: 'Bloqueio inválido.' };

  const deleted = await deleteTenantBlock(user.tenant.id, blockId);
  if (!deleted) return { message: 'Bloqueio não encontrado.' };

  await prisma.auditLog.create({
    data: { action: 'agenda.tenant.block.delete', userId: user.id, tenantId: user.tenant.id },
  });
  revalidatePath('/painel/agenda', 'layout');
  return { ok: true, message: 'Bloqueio removido.' };
}
