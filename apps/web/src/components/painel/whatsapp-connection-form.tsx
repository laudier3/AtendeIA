'use client';

import { useActionState, useState, useTransition } from 'react';
import { Button } from '@smartatende/ui';
import { Loader2, Search, Settings2, Sparkles } from 'lucide-react';

import {
  createWhatsAppConnectionAction,
  discoverWhatsAppNumbersAction,
  type WhatsAppConnectionState,
} from '@/app/actions/whatsapp';
import { FormMessage, TextField } from '@/components/auth/fields';
import { formatBrPhone, type DiscoveredWhatsAppNumber } from '@/lib/whatsapp/discovery';

/**
 * Formulário de conexão WhatsApp (Fases 3+7). "Conectar só com o token":
 * o modo automático cola o token de acesso, busca os números na API da
 * Meta (server action de descoberta) e o usuário só escolhe qual conectar;
 * o token de verificação é GERADO no servidor e o webhook pode ser
 * configurado automaticamente (quando o servidor tem o app da Meta). O
 * modo manual (3 campos) fica como fallback da busca. O pai remonta este
 * formulário (key) a cada conexão criada, limpando os campos; o gate de
 * assinatura e o limite de números são revalidados no servidor.
 */
export function WhatsAppConnectionForm({
  limit,
  used,
  autoWebhookAvailable,
}: {
  limit: number;
  used: number;
  /** Servidor tem WHATSAPP_APP_ID/SECRET → checkbox do webhook automático. */
  autoWebhookAvailable: boolean;
}) {
  const [state, action, isPending] = useActionState<WhatsAppConnectionState, FormData>(
    createWhatsAppConnectionAction,
    {},
  );

  const [mode, setMode] = useState<'auto' | 'manual'>('auto');
  const [accessToken, setAccessToken] = useState('');
  const [numbers, setNumbers] = useState<DiscoveredWhatsAppNumber[] | null>(null);
  const [discoveryMessage, setDiscoveryMessage] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [autoSubscribe, setAutoSubscribe] = useState(true);
  const [isDiscovering, startDiscovering] = useTransition();

  const reachedLimit = used >= limit;
  const selected = numbers?.find((number) => number.phoneNumberId === selectedId) ?? null;

  function handleDiscover() {
    startDiscovering(async () => {
      const result = await discoverWhatsAppNumbersAction(accessToken);
      setNumbers(result.numbers ?? null);
      setSelectedId(null);
      setDiscoveryMessage(result.message ?? null);
    });
  }

  return (
    <form
      action={action}
      className="space-y-4 rounded-xl border border-border/60 bg-background/40 p-4"
    >
      {/* Modo: automático (só o token) ou manual (ids na mão) */}
      <div className="flex items-center gap-2" role="tablist" aria-label="Modo de conexão">
        <Button
          type="button"
          variant={mode === 'auto' ? 'secondary' : 'ghost'}
          size="sm"
          role="tab"
          aria-selected={mode === 'auto'}
          onClick={() => setMode('auto')}
        >
          <Sparkles data-icon="inline-start" className="size-3" aria-hidden="true" />
          Conectar automaticamente
        </Button>
        <Button
          type="button"
          variant={mode === 'manual' ? 'secondary' : 'ghost'}
          size="sm"
          role="tab"
          aria-selected={mode === 'manual'}
          onClick={() => setMode('manual')}
        >
          <Settings2 data-icon="inline-start" className="size-3" aria-hidden="true" />
          Configuração manual
        </Button>
      </div>

      {mode === 'auto' ? (
        <>
          <p className="text-sm text-muted-foreground">
            Cole o token de acesso da Meta e o sistema encontra o número para você. Não precisa
            digitar IDs nem criar token de verificação.
          </p>

          <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
            <TextField
              id="accessToken"
              label="Token de acesso (Meta)"
              name="accessToken"
              type="password"
              placeholder="EAA..."
              autoComplete="new-password"
              value={accessToken}
              onChange={setAccessToken}
              errors={state.errors?.accessToken}
            />
            <Button
              type="button"
              variant="outline"
              disabled={isDiscovering || accessToken.trim().length < 20}
              onClick={handleDiscover}
            >
              {isDiscovering ? (
                <Loader2
                  data-icon="inline-start"
                  className="size-4 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Search data-icon="inline-start" className="size-4" aria-hidden="true" />
              )}
              Buscar meu número
            </Button>
          </div>

          {discoveryMessage && !numbers ? (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {discoveryMessage}
            </p>
          ) : null}

          {numbers && numbers.length > 0 ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-foreground">
                Escolha o número para conectar
              </legend>
              {numbers.map((number) => (
                <label
                  key={number.phoneNumberId}
                  className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5 text-sm has-[[data-state=checked]]:border-primary/60"
                >
                  <input
                    type="radio"
                    name="autoNumber"
                    className="mt-0.5 accent-primary"
                    checked={selectedId === number.phoneNumberId}
                    onChange={() => setSelectedId(number.phoneNumberId)}
                  />
                  <span className="flex-1">
                    <span className="font-medium text-foreground">
                      {formatBrPhone(number.displayPhoneNumber) ?? 'Número da Meta'}
                    </span>
                    {number.displayName ? (
                      <span className="ml-2 text-xs text-muted-foreground">
                        ({number.displayName})
                      </span>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    WABA {number.businessAccountId}
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}

          {selected ? (
            <>
              <input type="hidden" name="phoneNumberId" value={selected.phoneNumberId} />
              <input type="hidden" name="businessAccountId" value={selected.businessAccountId} />
              {selected.displayName ? (
                <input type="hidden" name="displayName" value={selected.displayName} />
              ) : null}
              {selected.displayPhoneNumber ? (
                <input type="hidden" name="displayPhone" value={selected.displayPhoneNumber} />
              ) : null}
            </>
          ) : null}

          {autoWebhookAvailable ? (
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                name="autoSubscribe"
                className="mt-0.5 accent-primary"
                checked={autoSubscribe}
                onChange={(event) => setAutoSubscribe(event.target.checked)}
              />
              <span>
                <span className="font-medium text-foreground">
                  Configurar o webhook automaticamente
                </span>
                <span className="block text-xs text-muted-foreground">
                  Ativa a conexão sem abrir o painel da Meta. Substitui a configuração de webhook
                  atual deste app na Meta.
                </span>
              </span>
            </label>
          ) : (
            <p className="text-xs text-muted-foreground">
              Após conectar, você configura o webhook na Meta colando a URL e o token de verificação
              exibidos no card da conexão.
            </p>
          )}
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Para quem prefere na mão: os três campos de antes. O token de verificação continua sendo
            gerado automaticamente.
          </p>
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
              value={accessToken}
              onChange={setAccessToken}
              errors={state.errors?.accessToken}
            />
          </div>
        </>
      )}

      <FormMessage message={state.message} ok={Boolean(state.verifyToken)} />

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          O token de acesso é encriptado no banco e nunca volta ao navegador.
        </p>
        <Button
          type="submit"
          disabled={isPending || reachedLimit || (mode === 'auto' && !selected)}
        >
          {isPending ? 'Conectando…' : 'Conectar'}
        </Button>
      </div>
    </form>
  );
}
