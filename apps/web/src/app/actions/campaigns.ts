'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  campaignSchema,
  cancelCampaignSchema,
  emailSchema,
  uuidSchema,
  whatsappCampaignScheduleSchema,
  whatsappCampaignUpdateSchema,
} from '@smartatende/validation';
import { canManageTenant } from '@/lib/analytics';
import { getClientIp, getCurrentUser } from '@/lib/auth';
import { formatBrazilDateTime } from '@/lib/agenda/scheduling-core';
import {
  CampaignMonthlyLimitError as CampaignEmailMonthlyLimitError,
  dispatchCampaign,
} from '@/lib/email/campaigns';
import { MailerNotConfiguredError } from '@/lib/email/config';
import { FixedWindowRateLimitError } from '@/lib/rate-limit';
import {
  CampaignMonthlyLimitError,
  CampaignScheduleError,
  cancelWhatsAppCampaign,
  resolveCampaignOffer,
  retryWhatsAppCampaign,
  scheduleWhatsAppCampaign,
  updateWhatsAppCampaign,
} from '@/lib/whatsapp/campaigns-server';

/**
 * Server Actions de campanhas (Fase 8 e-mail, Fase 9 WhatsApp): só papéis
 * de gestão (OWNER/ADMIN/MANAGER), zod na borda e parse dos destinatários
 * com erro de campo preciso. Rate limit e limite mensal vivem nas libs
 * (contagem única — nunca dupla na action + lib).
 */

export type CampaignFormState = {
  errors?: {
    subject?: string[];
    content?: string[];
    recipients?: string[];
    consent?: string[];
    offerId?: string[];
  };
  message?: string;
  ok?: boolean;
};

const MAX_RECIPIENTS = 500;

export async function sendCampaignAction(
  _prevState: CampaignFormState,
  formData: FormData,
): Promise<CampaignFormState> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Você não tem permissão para enviar campanhas.' };
  }

  const parsed = campaignSchema.safeParse({
    subject: formData.get('subject'),
    content: formData.get('content'),
    recipients: formData.get('recipients'),
    consent: formData.get('consent'),
    offerId: formData.get('offerId'),
  });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  // Destinatários: split em qualquer separador, normaliza e dedupe.
  const seen = new Set<string>();
  const emails: string[] = [];
  let invalid: string | null = null;
  for (const raw of parsed.data.recipients.split(/[\n,;]+/)) {
    const email = raw.trim().toLowerCase();
    if (!email) continue;
    if (emailSchema.safeParse(email).success) {
      if (!seen.has(email)) {
        seen.add(email);
        emails.push(email);
      }
    } else {
      invalid = email;
      break;
    }
  }
  if (invalid !== null) {
    return { errors: { recipients: [`E-mail inválido na lista: ${invalid}`] } };
  }
  if (emails.length === 0) {
    return { errors: { recipients: ['Informe ao menos um destinatário'] } };
  }
  if (emails.length > MAX_RECIPIENTS) {
    return {
      errors: { recipients: [`Máximo de ${MAX_RECIPIENTS} destinatários por campanha`] },
    };
  }

  // Link da biblioteca: SiteOffer de um Site do TENANT (anti-IDOR) —
  // snapshot para o e-mail; ausente = campanha sem link.
  const offerId = parsed.data.offerId || null;
  let offer: {
    id: string;
    kind: string;
    title: string;
    url: string;
    imageUrl: string | null;
    priceLabel: string | null;
  } | null = null;
  try {
    const resolved = await resolveCampaignOffer(user.tenant.id, offerId);
    offer = resolved
      ? {
          id: resolved.id,
          kind: resolved.kind,
          title: resolved.name,
          url: resolved.url,
          imageUrl: resolved.imageUrl,
          priceLabel: resolved.priceLabel,
        }
      : null;
  } catch (error) {
    if (error instanceof CampaignScheduleError) return { message: error.message };
    throw error;
  }

  const ip = await getClientIp();

  let result;
  try {
    result = await dispatchCampaign({
      tenantId: user.tenant.id,
      userId: user.id,
      subject: parsed.data.subject,
      content: parsed.data.content,
      emails,
      ip,
      offer,
    });
  } catch (error) {
    // Erros conhecidos viram mensagem honesta (spec §40); o resto propaga
    // (mesmo padrão das actions de autenticação).
    if (error instanceof MailerNotConfiguredError) {
      return {
        message:
          'Serviço de e-mail não configurado (RESEND_API_KEY e RESEND_FROM). A campanha não foi enviada.',
      };
    }
    if (error instanceof FixedWindowRateLimitError) return { message: error.message };
    if (error instanceof CampaignEmailMonthlyLimitError) return { message: error.message };
    throw error;
  }

  revalidatePath('/painel/campanhas');

  const parts = [`Campanha enviada para ${result.sent} destinatário(s).`];
  if (result.optedOut > 0) {
    parts.push(
      `${result.optedOut} e-mail(s) já havia(m) pedido descadastro e foi(ram) ignorado(s).`,
    );
  }
  return { message: parts.join(' '), ok: true };
}

export type ScheduleCampaignFormState = {
  errors?: {
    contactIds?: string[];
    offerId?: string[];
    content?: string[];
    templateName?: string[];
    scheduleDate?: string[];
    scheduleTime?: string[];
    consent?: string[];
  };
  message?: string;
  ok?: boolean;
};

const MAX_CONTACT_IDS = 500;

/**
 * Agenda uma campanha de WhatsApp (Fase 9). O form manda CSV de uuids dos
 * contatos marcados na página de Leads — cada id é validado como uuid e a
 * POSSE é revalidada tenant-scoped na lib (ids alheios descartados).
 */
export async function scheduleWhatsAppCampaignAction(
  _prevState: ScheduleCampaignFormState,
  formData: FormData,
): Promise<ScheduleCampaignFormState> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Você não tem permissão para agendar campanhas.' };
  }

  const parsed = whatsappCampaignScheduleSchema.safeParse({
    contactIds: formData.get('contactIds'),
    offerId: formData.get('offerId'),
    content: formData.get('content'),
    templateName: formData.get('templateName'),
    templateLanguage: formData.get('templateLanguage'),
    scheduleDate: formData.get('scheduleDate'),
    scheduleTime: formData.get('scheduleTime'),
    consent: formData.get('consent'),
  });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  // CSV de uuids: valida cada um, dedupe, cap 500.
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.data.contactIds.split(',')) {
    const id = raw.trim();
    if (!id) continue;
    if (!uuidSchema.safeParse(id).success) {
      return { errors: { contactIds: ['Seleção de contatos inválida — recarregue a página.'] } };
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (ids.length > MAX_CONTACT_IDS) {
    return { errors: { contactIds: [`Máximo de ${MAX_CONTACT_IDS} contatos por campanha`] } };
  }

  let result;
  try {
    result = await scheduleWhatsAppCampaign(
      user.tenant.id,
      user.id,
      {
        contactIds: ids,
        offerId: parsed.data.offerId || null,
        content: parsed.data.content,
        templateName: parsed.data.templateName || undefined,
        templateLanguage: parsed.data.templateLanguage,
        scheduleDate: parsed.data.scheduleDate,
        scheduleTime: parsed.data.scheduleTime,
      },
      new Date(),
    );
  } catch (error) {
    // Erros conhecidos viram mensagem honesta; o resto propaga.
    if (error instanceof FixedWindowRateLimitError) return { message: error.message };
    if (error instanceof CampaignMonthlyLimitError) return { message: error.message };
    if (error instanceof CampaignScheduleError) return { message: error.message };
    throw error;
  }

  revalidatePath('/painel/campanhas');
  return {
    message: `Campanha agendada para ${formatBrazilDateTime(result.scheduledAt)} com ${result.recipientCount} contato(s).`,
    ok: true,
  };
}

export type CancelCampaignFormState = { message?: string; ok?: boolean };

/** Edita uma campanha de WhatsApp AGENDADA: link (trocar/remover), texto,
 * template e horário. Bound com campaignId — useActionState no client. */
export async function updateWhatsAppCampaignAction(
  campaignId: string,
  _prevState: ScheduleCampaignFormState,
  formData: FormData,
): Promise<ScheduleCampaignFormState> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Você não tem permissão para editar campanhas.' };
  }

  const parsed = whatsappCampaignUpdateSchema.safeParse({
    campaignId,
    offerId: formData.get('offerId'),
    content: formData.get('content'),
    templateName: formData.get('templateName'),
    templateLanguage: formData.get('templateLanguage'),
    scheduleDate: formData.get('scheduleDate'),
    scheduleTime: formData.get('scheduleTime'),
  });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  let result;
  try {
    result = await updateWhatsAppCampaign(
      user.tenant.id,
      user.id,
      parsed.data.campaignId,
      {
        offerId: parsed.data.offerId || null,
        content: parsed.data.content,
        templateName: parsed.data.templateName || undefined,
        templateLanguage: parsed.data.templateLanguage,
        scheduleDate: parsed.data.scheduleDate,
        scheduleTime: parsed.data.scheduleTime,
      },
      new Date(),
    );
  } catch (error) {
    if (error instanceof CampaignScheduleError) return { message: error.message };
    throw error;
  }

  revalidatePath('/painel/campanhas');
  return {
    message: `Campanha atualizada para ${formatBrazilDateTime(result.scheduledAt)}.`,
    ok: true,
  };
}

/** Cancela uma campanha AGENDADA (ação bound no client). */
export async function cancelCampaignAction(campaignId: string): Promise<CancelCampaignFormState> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Você não tem permissão para cancelar campanhas.' };
  }

  const parsed = cancelCampaignSchema.safeParse({ campaignId });
  if (!parsed.success) return { message: 'Campanha inválida.' };

  const result = await cancelWhatsAppCampaign(user.tenant.id, user.id, parsed.data.campaignId);
  if (result.ok) revalidatePath('/painel/campanhas');
  return { message: result.message, ok: result.ok };
}

/** Reenfileira uma campanha de WhatsApp que FALHOU (ação bound no client). */
export async function retryCampaignAction(campaignId: string): Promise<CancelCampaignFormState> {
  const user = await getCurrentUser();
  if (!user) redirect('/entrar');
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Você não tem permissão para reprocessar campanhas.' };
  }

  const parsed = cancelCampaignSchema.safeParse({ campaignId });
  if (!parsed.success) return { message: 'Campanha inválida.' };

  const result = await retryWhatsAppCampaign(user.tenant.id, user.id, parsed.data.campaignId);
  if (result.ok) {
    revalidatePath('/painel/campanhas');
    revalidatePath(`/painel/campanhas/${parsed.data.campaignId}`);
  }
  return { message: result.message, ok: result.ok };
}
