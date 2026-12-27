'use client';

import { useActionState, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';

import { Button, cn } from '@smartatende/ui';
import { CopyButton } from '@/components/painel/copy-button';
import { revealVerifyTokenAction, type RevealSecretState } from '@/app/actions/whatsapp';

/**
 * Revelação de segredo sob demanda (token de verificação do webhook):
 * começa SEMPRE mascarado (o token não existe no HTML inicial), só Dono/
 * Admin consegue revelar (a action revalida o papel no servidor) e cada
 * revelação fica registrada no log de auditoria. Nada de credencial em
 * texto visível na tela principal.
 */
export function VerifyTokenReveal({ connectionId }: { connectionId: string }) {
  const [state, action, isPending] = useActionState<RevealSecretState, FormData>(
    revealVerifyTokenAction,
    {},
  );
  const [revealed, setRevealed] = useState(false);

  const token = state.token;
  const masked = token ? `${'•'.repeat(12)}${token.slice(-4)}` : '••••••••••••••••';

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-foreground">Token de verificação</p>
        {!token ? (
          <form action={action}>
            <input type="hidden" name="connectionId" value={connectionId} />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={isPending}
              title="Revelar o token (a ação fica registrada na auditoria)"
            >
              {isPending ? (
                <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              ) : (
                <Eye className="size-3.5" data-icon="inline-start" aria-hidden="true" />
              )}
              Revelar
            </Button>
          </form>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setRevealed((current) => !current)}
          >
            {revealed ? (
              <EyeOff className="size-3.5" data-icon="inline-start" aria-hidden="true" />
            ) : (
              <Eye className="size-3.5" data-icon="inline-start" aria-hidden="true" />
            )}
            {revealed ? 'Ocultar' : 'Mostrar'}
          </Button>
        )}
      </div>
      {state.message ? (
        <p className="mt-1 text-[11px] text-destructive">{state.message}</p>
      ) : (
        <div className="mt-1.5 flex items-center gap-2">
          <code
            className={cn(
              'block flex-1 break-all text-xs text-muted-foreground',
              !revealed && 'select-all',
            )}
          >
            {token && revealed ? token : masked}
          </code>
          {token ? <CopyButton value={token} label="Copiar token" /> : null}
        </div>
      )}
    </div>
  );
}
