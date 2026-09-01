'use client';

import { useActionState } from 'react';
import { Button } from '@atendeia/ui';
import { LogIn } from 'lucide-react';
import { loginAction, type AuthFormState } from '@/app/actions/auth';
import { FormMessage, TextField } from './fields';

/** Formulário de login (Server Action + useActionState → CSRF nativa). */
export function LoginForm() {
  const [state, action, isPending] = useActionState<AuthFormState, FormData>(
    loginAction,
    {},
  );

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <TextField
        id="login-email"
        label="E-mail"
        type="email"
        name="email"
        placeholder="voce@empresa.com.br"
        autoComplete="email"
        errors={state.errors?.email}
      />
      <TextField
        id="login-password"
        label="Senha"
        type="password"
        name="password"
        placeholder="••••••••"
        autoComplete="current-password"
        errors={state.errors?.password}
      />

      <FormMessage message={state.message} />

      <Button
        type="submit"
        size="lg"
        disabled={isPending}
        className="mt-2 h-11 w-full"
      >
        <LogIn data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Entrando…' : 'Entrar'}
      </Button>
    </form>
  );
}
