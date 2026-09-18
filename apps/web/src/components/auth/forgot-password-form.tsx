'use client';

import { useActionState } from 'react';
import { Button } from '@smartatende/ui';
import { KeyRound } from 'lucide-react';
import { requestPasswordResetAction, type ForgotPasswordState } from '@/app/actions/password-reset';
import { FormMessage, TextField } from './fields';

/**
 * Pedido de recuperação de senha. A resposta é sempre genérica
 * (anti-enumeração) — com mailer ausente, a exceção honesta aparece.
 */
export function ForgotPasswordForm() {
  const [state, action, isPending] = useActionState<ForgotPasswordState, FormData>(
    requestPasswordResetAction,
    {},
  );

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <TextField
        id="forgot-email"
        label="E-mail"
        type="email"
        name="email"
        placeholder="voce@empresa.com.br"
        autoComplete="email"
        errors={state.errors?.email}
      />
      <FormMessage message={state.message} {...(state.ok ? { ok: true } : {})} />
      <Button type="submit" size="lg" disabled={isPending} className="h-11 w-full">
        <KeyRound data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Enviando…' : 'Enviar link'}
      </Button>
    </form>
  );
}
