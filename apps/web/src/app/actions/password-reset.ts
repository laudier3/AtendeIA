'use server';

import { redirect } from 'next/navigation';
import { requestPasswordResetSchema, resetPasswordSchema } from '@smartatende/validation';
import { getClientIp } from '@/lib/auth';
import { requestPasswordReset, resetPassword } from '@/lib/email/flows';
import { hashToken } from '@/lib/email/tokens';
import {
  checkPasswordResetRateLimit,
  checkResetTokenRateLimit,
  FixedWindowRateLimitError,
} from '@/lib/rate-limit';

/**
 * Recuperação de senha (Fase 8, spec §5/§7/§30). Anti-enumeração nos DOIS
 * lados: o pedido responde sucesso genérico para e-mail desconhecido, e o
 * submit com token inválido responde erro genérico — a única exceção
 * honesta é o ambiente sem mailer (falha-fechada do projeto).
 *
 * Rate limits: 3 pedidos por e-mail/IP em 15 min; 5 tentativas por token
 * em 15 min (anti brute-force no link). `redirect()` FORA de try/catch
 * (contrato do Next 16).
 */

export type ForgotPasswordState = {
  errors?: { email?: string[] };
  message?: string;
  /** true = resposta de sucesso (tom verde no form). */
  ok?: boolean;
};

export async function requestPasswordResetAction(
  _prevState: ForgotPasswordState,
  formData: FormData,
): Promise<ForgotPasswordState> {
  const parsed = requestPasswordResetSchema.safeParse({
    email: formData.get('email'),
  });

  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  const { email } = parsed.data;
  const ip = await getClientIp();

  try {
    await checkPasswordResetRateLimit(email, ip);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) return { message: error.message };
    throw error;
  }

  const result = await requestPasswordReset(email);

  if (result === 'not-configured') {
    return {
      message:
        'O envio de e-mails não está configurado neste ambiente. Entre em contato com o suporte.',
    };
  }

  return {
    ok: true,
    message:
      'Se este e-mail estiver cadastrado, você receberá um link para redefinir sua senha em instantes.',
  };
}

export type ResetPasswordState = {
  errors?: { token?: string[]; password?: string[]; confirmPassword?: string[] };
  message?: string;
};

export async function resetPasswordAction(
  _prevState: ResetPasswordState,
  formData: FormData,
): Promise<ResetPasswordState> {
  const parsed = resetPasswordSchema.safeParse({
    token: formData.get('token'),
    password: formData.get('password'),
    confirmPassword: formData.get('confirmPassword'),
  });

  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  const { token, password } = parsed.data;

  // Anti brute-force por token (spec §7): conta ANTES do consumo — o
  // limite protege a tentativa, válida ou não.
  try {
    await checkResetTokenRateLimit(hashToken(token));
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) return { message: error.message };
    throw error;
  }

  const result = await resetPassword(token, password);

  if (result === 'invalid') {
    return {
      message: 'Link inválido, expirado ou já utilizado. Solicite uma nova recuperação de senha.',
    };
  }

  // Sucesso: todas as sessões foram revogadas (spec §7) — volta ao login.
  redirect('/entrar?senha-alterada=1');
}
