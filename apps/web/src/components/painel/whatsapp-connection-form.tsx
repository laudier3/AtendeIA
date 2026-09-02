'use client';

import { useActionState } from 'react';
import { Button } from '@atendeia/ui';

import {
  createWhatsAppConnectionAction,
  type WhatsAppConnectionState,
} from '@/app/actions/whatsapp';
import { FormMessage, TextField } from '@/components/auth/fields';

/**
 * Formulário de conexão WhatsApp (Fase 3). Os tokens viajam UMA vez como
 * senha até a Server Action, que encripta no banco e nunca os devolve —
 * por isso o pai remonta este formulário (key) a cada conexão criada,
 * limpando os campos do DOM. O gate de assinatura e o limite de números
 * são revalidados no servidor; aqui o botão só desabilita no limite.
 */
export function WhatsAppConnectionForm({ limit, used }: { limit: number; used: number }) {
  const [state, action, isPending] = useActionState<WhatsAppConnectionState, FormData>(
    createWhatsAppConnectionAction,
    {},
  );

  const reachedLimit = used >= limit;

  return (
    <form
      action={action}
      className="space-y-4 rounded-xl border border-border/60 bg-background/40 p-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id="phoneNumberId"
          label="ID do número (phone_number_id)"
          name="phoneNumberId"
          placeholder="123456789012345"
          autoComplete="off"
          errors={state.errors?.phoneNumberId}
        />
        <TextField
          id="businessAccountId"
          label="ID da conta de negócios (WABA ID)"
          name="businessAccountId"
          placeholder="987654321098765"
          autoComplete="off"
          errors={state.errors?.businessAccountId}
        />
        <TextField
          id="accessToken"
          label="Token de acesso (Meta)"
          name="accessToken"
          type="password"
          placeholder="EAA..."
          autoComplete="new-password"
          errors={state.errors?.accessToken}
        />
        <TextField
          id="verifyToken"
          label="Token de verificação (você escolhe)"
          name="verifyToken"
          type="password"
          placeholder="Um código secreto só seu"
          autoComplete="new-password"
          errors={state.errors?.verifyToken}
        />
      </div>

      <FormMessage message={state.message} />

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          O token é encriptado no banco e nunca volta ao navegador.
        </p>
        <Button type="submit" disabled={isPending || reachedLimit}>
          {isPending ? 'Salvando…' : 'Salvar conexão'}
        </Button>
      </div>
    </form>
  );
}
