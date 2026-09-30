'use client';

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { Button } from '@smartatende/ui';
import { LogIn } from 'lucide-react';
import { loginAction, type AuthFormState } from '@/app/actions/auth';
import { FormMessage, TextField } from './fields';
import { GoogleLogo } from './google-logo';
import { PasswordField } from './password-field';
import { ResendVerificationForm } from './resend-verification-form';

/**
 * Formulário de login (Server Action + useActionState → CSRF nativa).
 * O e-mail é controlado para o form de reenvio do gate de confirmação
 * (Fase 8) herdar o valor digitado — renderizado FORA do <form> para
 * nunca aninhar formulários. "Continuar com Google" (OAuth próprio,
 * mesma sessão do sistema) só aparece quando o servidor tem o OAuth
 * client configurado.
 */
export function LoginForm({ googleAvailable }: { googleAvailable: boolean }) {
  const [state, action, isPending] = useActionState<AuthFormState, FormData>(loginAction, {});
  const [email, setEmail] = useState('');

  return (
    <>
      {googleAvailable ? (
        <>
          <Link
            href="/api/auth/google/start"
            prefetch={false}
            className="flex h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-input bg-input/40 text-sm font-medium text-foreground outline-none transition-colors hover:bg-input/60 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <GoogleLogo />
            Continuar com Google
          </Link>
          <div className="flex items-center gap-3" aria-hidden="true">
            <span className="h-px flex-1 bg-border" />
            <span className="text-xs text-muted-foreground">ou entre com e-mail</span>
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      ) : null}

      <form action={action} className="flex flex-col gap-4" noValidate>
        <TextField
          id="login-email"
          label="E-mail"
          type="email"
          name="email"
          placeholder="voce@empresa.com.br"
          autoComplete="email"
          value={email}
          onChange={setEmail}
          errors={state.errors?.email}
        />
        <PasswordField
          id="login-password"
          label="Senha"
          name="password"
          placeholder="••••••••"
          autoComplete="current-password"
          errors={state.errors?.password}
        />

        <FormMessage message={state.message} />

        <Button type="submit" size="lg" disabled={isPending} className="mt-2 h-11 w-full">
          <LogIn data-icon="inline-start" aria-hidden="true" />
          {isPending ? 'Entrando…' : 'Entrar'}
        </Button>

        <p className="text-center text-sm">
          <Link href="/recuperar-senha" className="font-medium text-primary hover:underline">
            Esqueceu a senha?
          </Link>
        </p>
      </form>

      {state.requiresEmailVerification ? (
        <div className="mt-6 border-t border-border pt-6">
          <ResendVerificationForm initialEmail={email} />
        </div>
      ) : null}
    </>
  );
}
