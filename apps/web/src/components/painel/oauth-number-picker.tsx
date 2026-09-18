'use client';

import { useActionState, useState } from 'react';
import { Button } from '@smartatende/ui';

import { connectOAuthNumberAction, type OAuthConnectState } from '@/app/actions/whatsapp-oauth';
import { formatBrPhone, type DiscoveredWhatsAppNumber } from '@/lib/whatsapp/discovery';

/**
 * Escolha do número após autorizar no Facebook (Fase 9). O formulário
 * envia SÓ o phoneNumberId (hidden) — token, WABA e nome vêm do cookie
 * encriptado que o callback gravou; o servidor valida o id contra o
 * payload (fonte de verdade). Sucesso → redirect para Integrações com o
 * banner de conexão concluída.
 */
export function OAuthNumberPicker({ numbers }: { numbers: DiscoveredWhatsAppNumber[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [state, action, isPending] = useActionState<OAuthConnectState, FormData>(
    connectOAuthNumberAction,
    {},
  );

  return (
    <form
      action={action}
      className="space-y-4 rounded-xl border border-border/60 bg-background/40 p-4"
    >
      <p className="text-sm text-muted-foreground">
        Autorização concluída. Escolha o número para conectar ao painel — o token fica apenas no
        servidor, encriptado.
      </p>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">Números da sua conta</legend>
        {numbers.map((number) => (
          <label
            key={number.phoneNumberId}
            className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5 text-sm has-[[data-state=checked]]:border-primary/60"
          >
            <input
              type="radio"
              name="oauthNumber"
              className="mt-0.5 accent-primary"
              checked={selectedId === number.phoneNumberId}
              onChange={() => setSelectedId(number.phoneNumberId)}
            />
            <span className="flex-1">
              <span className="font-medium text-foreground">
                {formatBrPhone(number.displayPhoneNumber) ?? 'Número da Meta'}
              </span>
              {number.displayName ? (
                <span className="ml-2 text-xs text-muted-foreground">({number.displayName})</span>
              ) : null}
            </span>
            <span className="text-xs text-muted-foreground">WABA {number.businessAccountId}</span>
          </label>
        ))}
      </fieldset>

      {selectedId ? <input type="hidden" name="phoneNumberId" value={selectedId} /> : null}

      {state.message ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {state.message}
        </p>
      ) : null}

      <div className="flex items-center justify-end">
        <Button type="submit" disabled={!selectedId || isPending}>
          {isPending ? 'Conectando…' : 'Conectar número'}
        </Button>
      </div>
    </form>
  );
}
