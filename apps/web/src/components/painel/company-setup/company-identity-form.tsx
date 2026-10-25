'use client';

import { useActionState, useEffect, useRef, type RefObject } from 'react';

import { Banner } from '@/components/auth/fields';
import { saveCompanyIdentityAction, type CompanyConfigState } from '@/app/actions/company-config';
import type { CompanyConfigOverview, CompanyIdentityInput } from '@/lib/company-config-shared';

const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/50 focus:ring-2 focus:ring-primary/20';

function SmallField({
  id,
  label,
  name,
  type = 'text',
  placeholder,
  defaultValue,
  maxLength,
  errors,
}: {
  id: string;
  label: string;
  name: string;
  type?: 'text' | 'email' | 'url' | 'tel';
  placeholder?: string;
  defaultValue: string;
  maxLength?: number;
  errors?: string[] | undefined;
}) {
  const invalid = errors && errors.length > 0;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {label}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        placeholder={placeholder}
        defaultValue={defaultValue}
        maxLength={maxLength}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className={`${INPUT_CLASS} ${invalid ? 'border-destructive/60' : ''}`}
      />
      {invalid ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {errors[0]}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Passo 1 da configuração obrigatória (identidade da empresa) — o MESMO
 * form é usado pelo modal (wizard) e pela página /painel/configuracoes/
 * empresa. A action valida no servidor e persiste em CompanyConfig
 * (fonte de verdade — nunca o browser).
 */
export function CompanyIdentityForm({
  initial,
  formRef,
  onSaved,
  onDirty,
  onOverview,
  submitLabel = 'Salvar identidade',
}: {
  initial: CompanyIdentityInput;
  /** Ref do form (o modal envia pelo botão Continuar do rodapé). */
  formRef?: RefObject<HTMLFormElement | null>;
  /** Sucesso da action (o modal avança de passo). */
  onSaved?: () => void;
  /** Qualquer edição no passo (controle de alterações não salvas). */
  onDirty?: () => void;
  /** Overview fresco devolvido pela action (sobe para o provider). */
  onOverview?: (overview: CompanyConfigOverview) => void;
  submitLabel?: string;
}) {
  const [state, formAction] = useActionState<CompanyConfigState, FormData>(
    saveCompanyIdentityAction,
    {},
  );
  // Dispara SÓ quando uma action NOVA conclui com sucesso (state.ok de uma
  // gravação antiga não re-dispara ao digitar depois de salvo).
  const lastStateRef = useRef(state);
  useEffect(() => {
    if (state.ok && lastStateRef.current !== state) {
      lastStateRef.current = state;
      onSaved?.();
    }
  }, [state, onSaved]);
  useEffect(() => {
    if (state.overview) onOverview?.(state.overview);
  }, [state, onOverview]);

  const value = (field: keyof CompanyIdentityInput) => initial[field] ?? '';

  return (
    <form
      ref={formRef}
      action={formAction}
      noValidate
      onChangeCapture={onDirty}
      className="space-y-4"
    >
      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <SmallField
            id="cc-segment"
            label="Segmento do negócio (obrigatório)"
            name="segment"
            placeholder="Ex.: Odontologia, Beleza, Advocacia…"
            defaultValue={value('segment')}
            maxLength={80}
            errors={state.errors?.segment}
          />
        </div>
        <label className="sm:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-foreground">
            Descrição da empresa
          </span>
          <textarea
            name="description"
            defaultValue={value('description')}
            rows={3}
            maxLength={2000}
            placeholder="O que a empresa faz, diferenciais, história…"
            className={TEXTAREA_CLASS}
          />
          {state.errors?.description ? (
            <p className="mt-1 text-xs text-destructive">{state.errors.description[0]}</p>
          ) : null}
        </label>
        <SmallField
          id="cc-website"
          label="Site"
          name="website"
          type="url"
          placeholder="https://…"
          defaultValue={value('website')}
          maxLength={200}
          errors={state.errors?.website}
        />
        <SmallField
          id="cc-email"
          label="E-mail de contato"
          name="email"
          type="email"
          placeholder="contato@empresa.com"
          defaultValue={value('email')}
          maxLength={120}
          errors={state.errors?.email}
        />
        <SmallField
          id="cc-phone"
          label="Telefone"
          name="phone"
          type="tel"
          placeholder="(11) 99999-8888"
          defaultValue={value('phone')}
          maxLength={30}
          errors={state.errors?.phone}
        />
        <SmallField
          id="cc-address"
          label="Endereço"
          name="address"
          placeholder="Rua, número, bairro…"
          defaultValue={value('address')}
          maxLength={300}
          errors={state.errors?.address}
        />
        <SmallField
          id="cc-city"
          label="Cidade"
          name="city"
          defaultValue={value('city')}
          maxLength={80}
          errors={state.errors?.city}
        />
        <SmallField
          id="cc-state"
          label="Estado"
          name="state"
          placeholder="Ex.: SP"
          defaultValue={value('state')}
          maxLength={50}
          errors={state.errors?.state}
        />
        <SmallField
          id="cc-country"
          label="País"
          name="country"
          placeholder="Brasil"
          defaultValue={value('country')}
          maxLength={50}
          errors={state.errors?.country}
        />
      </div>

      <button
        type="submit"
        className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {submitLabel}
      </button>
    </form>
  );
}
