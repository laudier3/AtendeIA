'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import {
  createProfessionalAction,
  updateProfessionalAction,
  type ProfessionalActionState,
} from '@/app/actions/agenda';
import { Banner } from '@/components/auth/fields';
import { ProfessionalPhotoField } from '@/components/painel/agenda/professional-photo-field';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

export type ServiceOption = { id: string; name: string };

/**
 * Cadastro/edição de profissional: dados básicos + foto/descrição,
 * contato, serviços (checkboxes serializados em JSON), duração padrão,
 * intervalo e observações internas. A action revalida os ids com Zod e a
 * lib descarta ids de outro tenant. Limite do plano e assinatura viram
 * mensagem de erro honesta (vinda da action).
 */
export function ProfessionalForm({
  mode,
  services,
  professional,
  onDone,
}: {
  mode: 'create' | 'edit';
  services: readonly ServiceOption[];
  professional?: {
    id: string;
    name: string;
    role: string | null;
    serviceIds: string[];
    avatarUrl?: string | null;
    avatarType?: 'URL' | 'UPLOAD' | null;
    description?: string | null;
    phone?: string | null;
    email?: string | null;
    defaultDurationMinutes?: number | null;
    gapMinutes?: number | null;
    internalNotes?: string | null;
  };
  onDone?: () => void;
}) {
  const action = mode === 'create' ? createProfessionalAction : updateProfessionalAction;
  const [state, formAction, isPending] = useActionState<ProfessionalActionState, FormData>(
    action,
    {},
  );
  const [selected, setSelected] = useState<string[]>(() => professional?.serviceIds ?? []);
  // O widget de foto trava o botão enquanto houver foto NOVA pendente
  // (link não carregado ou arquivo escolhido sem enviar).
  const [photoValid, setPhotoValid] = useState(true);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  // Sucesso no edit fecha o formulário via onDone (o painel desmonta, o
  // que já zera campos e checkboxes — nada a resetar aqui).
  useEffect(() => {
    if (state.ok && mode === 'edit') {
      doneRef.current?.();
    }
  }, [state.ok, mode]);

  const toggleService = (id: string) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const serviceIdsJson = JSON.stringify(selected);

  return (
    <form action={formAction} noValidate className="space-y-4">
      {mode === 'edit' && professional ? (
        <input type="hidden" name="professionalId" value={professional.id} />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">Nome</span>
          <input
            type="text"
            name="name"
            defaultValue={professional?.name ?? ''}
            placeholder="Ex.: Dra. Ana Souza"
            required
            maxLength={80}
            className={`${INPUT_CLASS} w-full`}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">
            Cargo (opcional)
          </span>
          <input
            type="text"
            name="role"
            defaultValue={professional?.role ?? ''}
            placeholder="Ex.: Dentista"
            maxLength={80}
            className={`${INPUT_CLASS} w-full`}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Telefone (opcional)
            </span>
            <input
              type="text"
              name="phone"
              defaultValue={professional?.phone ?? ''}
              placeholder="(11) 99999-8888"
              maxLength={30}
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              E-mail (opcional)
            </span>
            <input
              type="email"
              name="email"
              defaultValue={professional?.email ?? ''}
              placeholder="ana@clinica.com"
              maxLength={120}
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
        </div>
      </div>

      {/* Foto: link (prova real no navegador) ou upload (storage interno
          persistente). O widget escreve os hidden avatarUrl/avatarType. */}
      <ProfessionalPhotoField
        savedPhoto={
          professional?.avatarUrl
            ? {
                // Enum do banco é maiúsculo (URL/UPLOAD); o widget usa
                // minúsculo — linhas legadas sem avatarType valem 'url'.
                type: professional.avatarType === 'UPLOAD' ? 'upload' : 'url',
                url: professional.avatarUrl,
              }
            : null
        }
        onValidityChange={setPhotoValid}
      />

      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">
          Apresentação (opcional)
        </span>
        <textarea
          name="description"
          rows={2}
          maxLength={1000}
          defaultValue={professional?.description ?? ''}
          placeholder="Breve descrição mostrada na escolha do profissional."
          className={`${INPUT_CLASS} h-auto w-full resize-y py-2`}
        />
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">
            Duração padrão (min)
          </span>
          <select
            name="defaultDurationMinutes"
            defaultValue={professional?.defaultDurationMinutes ?? ''}
            className={`${INPUT_CLASS} w-full`}
          >
            <option value="">Usar a da agenda ({'30'})</option>
            {[30, 60, 90, 120, 180, 240].map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">
            Intervalo entre atendimentos (min)
          </span>
          <select
            name="gapMinutes"
            defaultValue={professional?.gapMinutes ?? ''}
            className={`${INPUT_CLASS} w-full`}
          >
            <option value="">Usar o da agenda ({'0'})</option>
            {[0, 10, 15, 30, 60].map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes === 0 ? 'Sem intervalo' : `${minutes}`}
              </option>
            ))}
          </select>
        </label>
      </div>

      {services.length > 0 ? (
        <div>
          <span className="mb-1.5 block text-xs font-medium text-muted-foreground">
            Serviços que este profissional atende
          </span>
          <div className="flex flex-wrap gap-2">
            {services.map((service) => {
              const checked = selected.includes(service.id);
              return (
                <label
                  key={service.id}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                    checked
                      ? 'border-primary/50 bg-primary/10 text-foreground'
                      : 'border-border bg-background/40 text-muted-foreground hover:border-primary/30'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={checked}
                    onChange={() => toggleService(service.id)}
                  />
                  {service.name}
                </label>
              );
            })}
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Sem vínculo, o profissional atende qualquer serviço.
          </p>
        </div>
      ) : null}

      <input type="hidden" name="serviceIdsJson" value={serviceIdsJson} />

      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted-foreground">
          Observações internas (opcional)
        </span>
        <textarea
          name="internalNotes"
          rows={2}
          maxLength={1000}
          defaultValue={professional?.internalNotes ?? ''}
          placeholder="Visíveis só para a equipe — nunca para o cliente."
          className={`${INPUT_CLASS} h-auto w-full resize-y py-2`}
        />
      </label>

      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}
      {/* Nenhum erro de campo pode ficar invisível: mostra todos os campos
          reprovados pela action (não só "name"). */}
      {state.errors
        ? Object.entries(state.errors)
            .flatMap(([field, messages]) =>
              (messages ?? []).map((message) => `${field}: ${message}`),
            )
            .slice(0, 3)
            .map((message) => (
              <Banner key={message} tone="destructive">
                {message}
              </Banner>
            ))
        : null}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending || !photoValid}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : mode === 'create' ? (
            'Cadastrar profissional'
          ) : (
            'Salvar alterações'
          )}
        </Button>
        {mode === 'edit' && onDone ? (
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancelar
          </Button>
        ) : null}
      </div>
    </form>
  );
}
