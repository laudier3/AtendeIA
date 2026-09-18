'use client';

import { useActionState } from 'react';
import { Button } from '@smartatende/ui';
import { ShieldCheck } from 'lucide-react';
import { resetPasswordAction, type ResetPasswordState } from '@/app/actions/password-reset';
import { FormMessage, TextField } from './fields';

/**
 * Redefinição de senha com token vindo do link (input hidden — o token
 * nunca aparece na URL após o submit, só na carga da página). Erro de
 * token é genérico; em sucesso a action redireciona para /entrar.
 */
export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, isPending] = useActionState<ResetPasswordState, FormData>(
    resetPasswordAction,
    {},
  );

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="token" value={token} />
      <TextField
        id="reset-password"
        label="Nova senha"
        type="password"
        name="password"
        placeholder="••••••••"
        autoComplete="new-password"
        errors={state.errors?.password}
      />
      <TextField
        id="reset-confirm"
        label="Confirme a nova senha"
        type="password"
        name="confirmPassword"
        placeholder="••••••••"
        autoComplete="new-password"
        errors={state.errors?.confirmPassword}
      />
      <FormMessage message={state.message} />
      <Button type="submit" size="lg" disabled={isPending} className="h-11 w-full">
        <ShieldCheck data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Redefinindo…' : 'Redefinir senha'}
      </Button>
    </form>
  );
}
