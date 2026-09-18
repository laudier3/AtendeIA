'use server';

import { resendVerificationSchema } from '@smartatende/validation';
import { getClientIp } from '@/lib/auth';
import { resendVerification } from '@/lib/email/flows';
import { checkEmailVerifyRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit';

/**
 * Reenvio do e-mail de confirmação (Fase 8). Anti-enumeração: resposta
 * genérica de sucesso para e-mail desconhecido OU já verificado; única
 * exceção honesta é o ambiente sem mailer (falha-fechada do projeto).
 * Rate limit próprio: 3 por e-mail/IP em 15 min (spec §30).
 */

export type ResendVerificationState = {
  errors?: { email?: string[] };
  message?: string;
  /** true = resposta de sucesso (tom verde no form). */
  ok?: boolean;
};

export async function resendVerificationAction(
  _prevState: ResendVerificationState,
  formData: FormData,
): Promise<ResendVerificationState> {
  const parsed = resendVerificationSchema.safeParse({
    email: formData.get('email'),
  });

  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  const { email } = parsed.data;
  const ip = await getClientIp();

  try {
    await checkEmailVerifyRateLimit(email, ip);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) return { message: error.message };
    throw error;
  }

  const result = await resendVerification(email);

  if (result === 'not-configured') {
    return {
      message:
        'O envio de e-mails não está configurado neste ambiente. Entre em contato com o suporte.',
    };
  }

  return {
    ok: true,
    message:
      'Se este e-mail estiver cadastrado e ainda não confirmado, você receberá um novo link em instantes.',
  };
}
