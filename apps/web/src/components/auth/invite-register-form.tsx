'use client';

import { useActionState } from 'react';

import { Button } from '@smartatende/ui';
import {
  professionalInviteRegisterAction,
  type InviteRegisterState,
} from '@/app/actions/professional-access';
import { FormMessage, TextField } from './fields';
import { PasswordField } from './password-field';

/**
 * Registro de profissional convidado (spec de evolução §6): o e-mail vem
 * do token resolvido no servidor (fixo, não editável) e NÃO há empresa
 * para criar — o tenant é o do convite. A action cria a conta, liga a
 * membership PROFESSIONAL e ativa o acesso.
 */
export function InviteRegisterForm({
  token,
  email,
  companyName,
  professionalName,
}: {
  token: string;
  email: string;
  companyName: string;
  professionalName: string;
}) {
  const actionWithToken = professionalInviteRegisterAction.bind(null, token);
  const [state, action, isPending] = useActionState<InviteRegisterState, FormData>(
    actionWithToken,
    {},
  );

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <p className="rounded-lg border border-primary/25 bg-primary/8 px-3 py-2 text-sm text-primary">
        Convite de <strong>{companyName}</strong> para o acesso profissional de{' '}
        <strong>{professionalName}</strong>.
      </p>

      <TextField
        id="invite-name"
        label="Seu nome"
        name="name"
        placeholder="Maria Silva"
        autoComplete="name"
        errors={state.errors?.name}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-foreground">E-mail (definido pela empresa)</span>
        <span className="flex h-10 w-full items-center rounded-lg border border-border bg-muted/40 px-3 text-sm text-muted-foreground">
          {email}
        </span>
      </div>
      <PasswordField
        id="invite-password"
        label="Senha"
        name="password"
        autoComplete="new-password"
        errors={state.errors?.password}
      />

      {state.message ? <FormMessage message={state.message} /> : null}

      <Button type="submit" disabled={isPending} className="w-full">
        {isPending ? 'Criando acesso…' : 'Criar conta e entrar'}
      </Button>
    </form>
  );
}
