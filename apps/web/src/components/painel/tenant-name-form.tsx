'use client';

import { useActionState } from 'react';
import { CheckCircle2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { updateTenantNameAction, type TenantSettingsState } from '@/app/actions/painel';

/**
 * Formulário de nome da empresa (Configurações). Server Action com
 * validação Zod na borda e permissão revalidada no servidor — o client
 * apenas submete e exibe o resultado.
 */
export function TenantNameForm({ initialName }: { initialName: string }) {
  const [state, action, isPending] = useActionState<TenantSettingsState, FormData>(
    updateTenantNameAction,
    {},
  );

  return (
    <form action={action} className="flex flex-col gap-3" noValidate>
      <label htmlFor="tenant-name" className="text-sm font-medium text-foreground">
        Nome da empresa
      </label>
      <input
        id="tenant-name"
        name="name"
        type="text"
        defaultValue={initialName}
        autoComplete="organization"
        aria-invalid={state.errors?.name ? true : undefined}
        aria-describedby={state.errors?.name ? 'tenant-name-error' : undefined}
        className="h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20"
      />
      {state.errors?.name ? (
        <p id="tenant-name-error" className="text-xs text-destructive">
          {state.errors.name[0]}
        </p>
      ) : null}
      {state.message ? (
        <p className="flex items-center gap-1.5 text-sm text-primary" role="status">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          {state.message}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={isPending} size="sm">
          {isPending ? 'Salvando…' : 'Salvar alterações'}
        </Button>
      </div>
    </form>
  );
}
