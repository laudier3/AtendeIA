'use client';

import { useActionState } from 'react';
import { Loader2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { saveCompanyAiExtrasAction, type CompanyConfigState } from '@/app/actions/company-config';
import { Banner } from '@/components/auth/fields';
import type { CompanyAiExtrasInput } from '@/lib/company-config-shared';

const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';

function ExtrasTextarea({
  id,
  label,
  name,
  defaultValue,
  rows,
  maxLength,
  placeholder,
  errors,
}: {
  id: string;
  label: string;
  name: string;
  defaultValue: string;
  rows: number;
  maxLength: number;
  placeholder: string;
  errors?: string[] | undefined;
}) {
  const invalid = errors && errors.length > 0;
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <textarea
        id={id}
        name={name}
        defaultValue={defaultValue}
        rows={rows}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className={`${TEXTAREA_CLASS} ${invalid ? 'border-destructive/60' : ''}`}
      />
      {invalid ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {errors[0]}
        </p>
      ) : null}
    </label>
  );
}

/**
 * Os 3 campos de extras da IA (saudação/apresentação/regras de humano) —
 * MESMOS campos do passo 2 do modal de configuração (CompanyConfig é a
 * fonte única). Renderizados dentro de um grid sm:grid-cols-2 (as regras
 * de humano ocupam as 2 colunas). Usado pelo modal e pelo form da página
 * Dados da empresa.
 */
export function CompanyAiExtrasFields({
  defaults,
  errors,
  idPrefix = 'cc-ai',
}: {
  defaults: CompanyAiExtrasInput;
  // | undefined explícito: os states de useActionState tipam errors como
  // `{ [field: string]: string[] } | undefined` (exactOptionalPropertyTypes).
  errors?: Record<string, string[] | undefined> | undefined;
  idPrefix?: string;
}) {
  return (
    <>
      <ExtrasTextarea
        id={`${idPrefix}-greeting`}
        label="Saudação da IA (início do atendimento)"
        name="aiGreeting"
        defaultValue={defaults.aiGreeting ?? ''}
        rows={2}
        maxLength={500}
        placeholder='Ex.: "Olá! Bem-vindo à Clínica Vida. Como posso ajudar?"'
        errors={errors?.aiGreeting}
      />
      <ExtrasTextarea
        id={`${idPrefix}-presentation`}
        label="Apresentação da empresa"
        name="aiPresentation"
        defaultValue={defaults.aiPresentation ?? ''}
        rows={3}
        maxLength={2000}
        placeholder="O que a IA deve dizer ao descrever a empresa…"
        errors={errors?.aiPresentation}
      />
      <div className="sm:col-span-2">
        <ExtrasTextarea
          id={`${idPrefix}-handoff`}
          label="Regras de encaminhamento para humano"
          name="humanTransferRules"
          defaultValue={defaults.humanTransferRules ?? ''}
          rows={2}
          maxLength={2000}
          placeholder='Ex.: "Encaminhe reclamações, pedidos de cancelamento e urgências."'
          errors={errors?.humanTransferRules}
        />
      </div>
    </>
  );
}

/** Form da página Dados da empresa (configurações): salva SÓ os extras —
 * mesmo upsert (CompanyConfig) do passo 2 do modal. Editar degrada a
 * revisão da configuração (o assistente pede para concluir de novo). */
export function CompanyAiExtrasForm({ initial }: { initial: CompanyAiExtrasInput }) {
  const [state, action, isPending] = useActionState<CompanyConfigState, FormData>(
    saveCompanyAiExtrasAction,
    {},
  );

  return (
    <form action={action} noValidate className="space-y-4">
      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <CompanyAiExtrasFields defaults={initial} errors={state.errors} idPrefix="ce" />
      </div>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : (
            'Salvar saudação e apresentação'
          )}
        </Button>
      </div>
    </form>
  );
}
