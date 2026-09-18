'use client';

import { useActionState } from 'react';
import { CheckCircle2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { updateTenantWhatsAppNumberAction, type TenantSettingsState } from '@/app/actions/painel';

/**
 * Formulário do número do WhatsApp da empresa (Configurações). Mesmo
 * padrão do TenantNameForm: Server Action com validação Zod na borda e
 * permissão revalidada no servidor. Vazio limpa o campo.
 */
export function TenantWhatsAppForm({
  initialWhatsAppNumber,
}: {
  initialWhatsAppNumber: string | null;
}) {
  const [state, action, isPending] = useActionState<TenantSettingsState, FormData>(
    updateTenantWhatsAppNumberAction,
    {},
  );

  return (
    <form action={action} className="flex flex-col gap-3" noValidate>
      <label htmlFor="tenant-whatsapp-number" className="text-sm font-medium text-foreground">
        Número do WhatsApp
      </label>
      <input
        id="tenant-whatsapp-number"
        name="whatsappNumber"
        type="tel"
        defaultValue={initialWhatsAppNumber ?? ''}
        autoComplete="tel"
        inputMode="tel"
        placeholder="+5511999998888"
        aria-invalid={state.errors?.whatsappNumber ? true : undefined}
        aria-describedby={state.errors?.whatsappNumber ? 'tenant-whatsapp-number-error' : undefined}
        className="h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20"
      />
      <p className="text-xs text-muted-foreground">
        Número que irá responder as conversas e receber mensagens no WhatsApp (formato
        internacional). Deixe vazio para limpar. Depois de salvar, conecte o número na aba
        Integrações para ativar o atendimento.
      </p>
      {state.errors?.whatsappNumber ? (
        <p id="tenant-whatsapp-number-error" className="text-xs text-destructive">
          {state.errors.whatsappNumber[0]}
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
          {isPending ? 'Salvando…' : 'Salvar número'}
        </Button>
      </div>
    </form>
  );
}
