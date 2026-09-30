'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { Badge, Button } from '@smartatende/ui';
import { Rocket } from 'lucide-react';
import { registerAction, type AuthFormState } from '@/app/actions/auth';
import { FormMessage, TextField } from './fields';
import { GoogleLogo } from './google-logo';
import { PasswordField } from './password-field';

/**
 * Formulário de registro. `planCode` vem da URL (?plano=CODE) resolvido
 * no servidor — a action valida o código no banco antes de usar.
 * "Continuar com Google" usa o MESMO OAuth do login com ?fluxo=registrar
 * (o callback cria a conta e preserva o plano do state) e só aparece
 * quando o servidor tem o OAuth client configurado — renderizado FORA do
 * <form> para nunca aninhar formulários.
 */
export function RegisterForm({
  planCode,
  planName,
  googleAvailable,
  googleSignupHref,
}: {
  planCode?: string | undefined;
  planName?: string | undefined;
  googleAvailable: boolean;
  googleSignupHref?: string | undefined;
}) {
  const actionWithPlan = registerAction.bind(null, planCode);
  const [state, action, isPending] = useActionState<AuthFormState, FormData>(actionWithPlan, {});

  return (
    <>
      {googleAvailable ? (
        <>
          <Link
            href={googleSignupHref ?? '/api/auth/google/start?fluxo=registrar'}
            prefetch={false}
            className="flex h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-input bg-input/40 text-sm font-medium text-foreground outline-none transition-colors hover:bg-input/60 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <GoogleLogo />
            Continuar com Google
          </Link>
          <div className="flex items-center gap-3" aria-hidden="true">
            <span className="h-px flex-1 bg-border" />
            <span className="text-xs text-muted-foreground">ou crie com e-mail</span>
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      ) : null}

      <form action={action} className="flex flex-col gap-4" noValidate>
        {planName ? (
          <p className="flex items-center justify-center gap-2 rounded-lg border border-primary/25 bg-primary/8 px-3 py-2 text-sm text-primary">
            <Badge>Plano escolhido</Badge>
            {planName}
          </p>
        ) : null}

        <TextField
          id="register-name"
          label="Seu nome"
          name="name"
          placeholder="Maria Silva"
          autoComplete="name"
          errors={state.errors?.name}
        />
        <TextField
          id="register-company"
          label="Nome da empresa"
          name="companyName"
          placeholder="Clínica Vida"
          autoComplete="organization"
          errors={state.errors?.companyName}
        />
        <TextField
          id="register-email"
          label="E-mail"
          type="email"
          name="email"
          placeholder="voce@empresa.com.br"
          autoComplete="email"
          errors={state.errors?.email}
        />
        <PasswordField
          id="register-password"
          label="Senha"
          name="password"
          placeholder="Mínimo de 8 caracteres"
          autoComplete="new-password"
          errors={state.errors?.password}
        />

        <FormMessage message={state.message} />

        <Button type="submit" size="lg" disabled={isPending} className="mt-2 h-11 w-full">
          <Rocket data-icon="inline-start" aria-hidden="true" />
          {isPending ? 'Criando conta…' : 'Criar conta'}
        </Button>
      </form>
    </>
  );
}
