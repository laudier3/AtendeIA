'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { campaignSchema, emailSchema } from '@smartatende/validation';
import { canManageTenant } from '@/lib/analytics';
import { getClientIp, getCurrentUser } from '@/lib/auth';
import { CampaignMonthlyLimitError, dispatchCampaign } from '@/lib/email/campaigns';
import { MailerNotConfiguredError } from '@/lib/email/config';
import { FixedWindowRateLimitError } from '@/lib/rate-limit';

/**
 * Server Action de campanhas (Fase 8, spec §35): só papéis de gestão
 * (OWNER/ADMIN/MANAGER), zod na borda e parse dos destinatários com erro
 * de campo preciso (separadores linha/vírgula/ponto-e-vírgula, minúsculas,
 * dedupe, máx. 500). Rate limit e limite mensal vivem no dispatchCampaign
 * (contagem única — nunca dupla na action + lib).
 */

export type CampaignFormState = {
  errors?: {
    subject?: string[];
    content?: string[];
    recipients?: string[];
    consent?: string[];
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
    if (error instanceof CampaignMonthlyLimitError) return { message: error.message };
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
