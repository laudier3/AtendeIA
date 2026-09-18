'use client';

import { useActionState, useState } from 'react';
import { Button } from '@smartatende/ui';
import { MailCheck } from 'lucide-react';
import { resendVerificationAction, type ResendVerificationState } from '@/app/actions/email';
import { FormMessage, TextField } from './fields';

/**
 * Reenvio do e-mail de confirmação. Usado na página /verificar-email e,
 * inline, no login bloqueado pelo gate (o e-mail digitado é herdado via
 * `initialEmail` — o campo fica controlado nos dois contextos).
 */
export function ResendVerificationForm({ initialEmail = '' }: { initialEmail?: string }) {
  const [state, action, isPending] = useActionState<ResendVerificationState, FormData>(
    resendVerificationAction,
    {},
  );
  const [email, setEmail] = useState(initialEmail);

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <p className="text-sm text-muted-foreground">
        Não recebeu o link? Confira o spam ou reenvie:
      </p>
      <TextField
        id="resend-email"
        label="E-mail"
        type="email"
        name="email"
        placeholder="voce@empresa.com.br"
        autoComplete="email"
        value={email}
        onChange={setEmail}
        errors={state.errors?.email}
      />
      <FormMessage message={state.message} {...(state.ok ? { ok: true } : {})} />
      <Button type="submit" size="lg" disabled={isPending} className="h-11 w-full">
        <MailCheck data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Enviando…' : 'Reenviar link'}
      </Button>
    </form>
  );
}
