'use client';

import { useActionState } from 'react';
import { Badge, Button } from '@atendeia/ui';
import { Rocket } from 'lucide-react';
import { registerAction, type AuthFormState } from '@/app/actions/auth';
import { FormMessage, TextField } from './fields';

/**
 * Formulário de registro. `planCode` vem da URL (?plano=CODE) resolvido
 * no servidor — a action valida o código no banco antes de usar.
 */
export function RegisterForm({
  planCode,
  planName,
}: {
  planCode?: string | undefined;
  planName?: string | undefined;
}) {
  const actionWithPlan = registerAction.bind(null, planCode);
  const [state, action, isPending] = useActionState<AuthFormState, FormData>(
    actionWithPlan,
    {},
  );

  return (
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
      <TextField
        id="register-password"
        label="Senha"
        type="password"
        name="password"
        placeholder="Mínimo de 8 caracteres"
        autoComplete="new-password"
        errors={state.errors?.password}
      />

      <FormMessage message={state.message} />

      <Button
        type="submit"
        size="lg"
        disabled={isPending}
        className="mt-2 h-11 w-full"
      >
        <Rocket data-icon="inline-start" aria-hidden="true" />
        {isPending ? 'Criando conta…' : 'Criar conta'}
      </Button>
    </form>
  );
}
