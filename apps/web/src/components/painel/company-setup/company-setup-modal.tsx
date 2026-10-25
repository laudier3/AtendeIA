'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Dialog } from '@base-ui/react/dialog';
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  CircleAlert,
  HelpCircle,
  PartyPopper,
  ShoppingBag,
  X,
} from 'lucide-react';

import { Banner } from '@/components/auth/fields';
import {
  addCompanyFaqItemAction,
  completeCompanyConfigAction,
  saveCompanyAiAction,
  type CompanyConfigState,
} from '@/app/actions/company-config';
import {
  COMPANY_CONFIG_REQUIREMENT_LABELS,
  type CompanyConfigOverview,
} from '@/lib/company-config-shared';
import { CompanyIdentityForm } from './company-identity-form';

const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/50 focus:ring-2 focus:ring-primary/20';

const STEPS = [
  { label: 'Identidade', short: 'Empresa' },
  { label: 'IA', short: 'IA' },
  { label: 'Serviços', short: 'Catálogo' },
  { label: 'Agenda', short: 'Agenda' },
  { label: 'FAQ', short: 'FAQ' },
  { label: 'Revisão', short: 'Revisão' },
] as const;

export type CompanyAgentDefaults = {
  name: string;
  personality: string;
  tone: string;
  language: string;
  objective: string;
  useEmojis: boolean;
  responseLength: 'curto' | 'medio' | 'longo';
};

/** Dispara onSaved só quando uma action NOVA conclui com sucesso. */
function useActionSaved(state: CompanyConfigState, onSaved?: () => void) {
  const lastRef = useRef(state);
  useEffect(() => {
    if (state.ok && lastRef.current !== state) {
      lastRef.current = state;
      onSaved?.();
    }
  }, [state, onSaved]);
}

function StepField({
  id,
  label,
  name,
  defaultValue,
  maxLength,
  errors,
}: {
  id: string;
  label: string;
  name: string;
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

function StepTextarea({
  id,
  label,
  name,
  defaultValue,
  rows = 3,
  maxLength,
  placeholder,
  errors,
}: {
  id: string;
  label: string;
  name: string;
  defaultValue: string;
  rows?: number;
  maxLength?: number;
  placeholder?: string;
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

function RequirementChip({ met, label }: { met: boolean; label: string }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      {met ? (
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
      ) : (
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden="true" />
      )}
      <span className={met ? 'text-muted-foreground' : 'text-foreground'}>{label}</span>
    </li>
  );
}

/**
 * Modal de CONFIGURAÇÃO OBRIGATÓRIA da empresa (6 passos). Montado UMA
 * vez pelo CompanySetupProvider (painel/layout) — sem instâncias nem
 * timers duplicados. O estado vem SEMPRE do servidor (overview); o browser
 * não guarda nada. Fechar (Esc/backdrop/X) NUNCA marca completo — só a
 * revisão final valida no backend. Alterações não salvas pedem confirmação
 * antes de sair do passo/fechar. Acessibilidade/foco: Base UI Dialog.
 */
export function CompanySetupModal({
  open,
  onOpenChange,
  overview,
  agent,
  onOverviewChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  overview: CompanyConfigOverview;
  agent: CompanyAgentDefaults;
  onOverviewChange: (overview: CompanyConfigOverview) => void;
}) {
  const [step, setStep] = useState(0);
  const [dirty, setDirty] = useState(false);
  // Confirmação de descarte (fechar ou trocar de passo com edição pendente).
  const [pendingClose, setPendingClose] = useState(false);
  const [pendingStep, setPendingStep] = useState<number | null>(null);

  const identityFormRef = useRef<HTMLFormElement | null>(null);
  const aiFormRef = useRef<HTMLFormElement | null>(null);

  const [aiState, aiAction] = useActionState<CompanyConfigState, FormData>(saveCompanyAiAction, {});
  const [faqState, faqAction] = useActionState<CompanyConfigState, FormData>(
    addCompanyFaqItemAction,
    {},
  );
  const [completeState, completeAction] = useActionState<CompanyConfigState, FormData>(
    completeCompanyConfigAction,
    {},
  );

  // Overview fresco devolvido pelas actions → sobe para o provider
  // (status efetivo em tela, requisitos e contagens atualizados). O passo
  // 1 dispara via onOverview do CompanyIdentityForm (state interno dele).
  useEffect(() => {
    if (aiState.overview) onOverviewChange(aiState.overview);
  }, [aiState, onOverviewChange]);
  useEffect(() => {
    if (faqState.overview) onOverviewChange(faqState.overview);
  }, [faqState, onOverviewChange]);
  useEffect(() => {
    if (completeState.overview) onOverviewChange(completeState.overview);
  }, [completeState, onOverviewChange]);

  const completed = overview.status === 'COMPLETE';
  const completedThisSession = completeState.ok && completed;

  function tryClose() {
    if (dirty) setPendingClose(true);
    else onOpenChange(false);
  }

  function tryGoTo(target: number) {
    if (dirty && target !== step) setPendingStep(target);
    else setStep(target);
  }

  function discard() {
    setDirty(false);
    if (pendingClose) {
      setPendingClose(false);
      onOpenChange(false);
    }
    if (pendingStep !== null) {
      setStep(pendingStep);
      setPendingStep(null);
    }
  }

  function handleOpenChange(next: boolean) {
    if (!next) tryClose();
    else onOpenChange(true);
  }

  // Passos 1/2 salvam no "Continuar" (requestSubmit) e só avançam com a
  // action bem-sucedida — o passo 1 avisa via onSaved do form de
  // identidade; o passo 2 via useActionSaved do próprio state.
  function handleContinue() {
    if (step === 0) identityFormRef.current?.requestSubmit();
    else if (step === 1) aiFormRef.current?.requestSubmit();
    else if (step < STEPS.length - 1) tryGoTo(step + 1);
  }

  useActionSaved(aiState, () => {
    setDirty(false);
    setStep(2);
  });

  // Confirmação de descarte em primeiro plano (sem fechar o diálogo).
  const showDiscard = pendingClose || pendingStep !== null;

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 flex max-h-[92dvh] w-[min(94vw,42rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border/70 bg-background shadow-2xl outline-none">
          {/* Cabeçalho fixo: título + progresso + fechar */}
          <div className="border-b border-border/60 px-5 pt-5 pb-4 sm:px-6">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <Dialog.Title className="text-lg font-bold tracking-tight sm:text-xl">
                  {completedThisSession
                    ? 'Configuração concluída'
                    : `Configure sua empresa — passo ${step + 1} de ${STEPS.length}`}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                  {completedThisSession
                    ? 'A IA já usa esses dados no atendimento.'
                    : 'Essas informações alimentam a IA de atendimento. Você pode fechar e continuar depois — o assistente reabre até concluir.'}
                </Dialog.Description>
              </div>
              <Dialog.Close
                aria-label="Fechar configuração"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <X className="size-5" aria-hidden="true" />
              </Dialog.Close>
            </div>

            {/* Progresso dos 6 passos */}
            <ol className="mt-4 flex items-center gap-1.5" aria-label="Progresso da configuração">
              {STEPS.map((item, index) => (
                <li key={item.label} className="flex flex-1 flex-col gap-1">
                  <span
                    aria-current={index === step ? 'step' : undefined}
                    className={`h-1.5 rounded-full transition-colors ${
                      index <= step ? 'bg-primary' : 'bg-border'
                    }`}
                  />
                  <span
                    className={`truncate text-[11px] ${
                      index === step ? 'font-medium text-foreground' : 'text-muted-foreground'
                    }`}
                  >
                    {item.short}
                  </span>
                </li>
              ))}
            </ol>
          </div>

          {/* Corpo rolável */}
          <div className="flex-1 overflow-y-auto px-5 py-4 sm:px-6">
            {showDiscard ? (
              <div className="flex flex-col items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
                <p className="text-sm font-medium text-foreground">
                  Você tem alterações não salvas neste passo.
                </p>
                <p className="text-sm text-muted-foreground">
                  {pendingClose
                    ? 'Fechar agora descarta o que foi digitado (nada é salvo — a configuração continua incompleta).'
                    : 'Mudar de passo descarta o que foi digitado.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={discard}
                    className="inline-flex h-9 items-center justify-center rounded-lg bg-destructive px-3 text-sm font-semibold text-destructive-foreground outline-none transition-colors hover:bg-destructive/90 focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    Descartar alterações
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingClose(false);
                      setPendingStep(null);
                    }}
                    className="inline-flex h-9 items-center justify-center rounded-lg border border-border px-3 text-sm font-medium text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    Continuar editando
                  </button>
                </div>
              </div>
            ) : completedThisSession ? (
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                <span className="flex size-14 items-center justify-center rounded-full bg-primary/15 text-primary ring-1 ring-primary/25">
                  <PartyPopper className="size-7" aria-hidden="true" />
                </span>
                <h3 className="text-lg font-semibold tracking-tight">Tudo pronto!</h3>
                <p className="max-w-sm text-sm text-muted-foreground">
                  Configuração salva e validada. A IA de atendimento já usa segmento, saudação,
                  apresentação, catálogo, agenda e FAQ da sua empresa.
                </p>
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="mt-2 inline-flex h-10 items-center justify-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  Fechar
                </button>
              </div>
            ) : (
              <>
                {step === 0 && (
                  <CompanyIdentityForm
                    initial={overview.identity}
                    formRef={identityFormRef}
                    onDirty={() => setDirty(true)}
                    onSaved={() => {
                      setDirty(false);
                      setStep(1);
                    }}
                    onOverview={onOverviewChange}
                    submitLabel="Salvar e continuar"
                  />
                )}

                {step === 1 && (
                  <form
                    ref={aiFormRef}
                    action={aiAction}
                    noValidate
                    onChangeCapture={() => setDirty(true)}
                    className="space-y-4"
                  >
                    {aiState.message ? (
                      <Banner tone={aiState.ok ? 'success' : 'destructive'}>
                        {aiState.message}
                      </Banner>
                    ) : null}
                    <div className="grid gap-4 sm:grid-cols-2">
                      <StepField
                        id="cc-ai-name"
                        label="Nome da assistente"
                        name="name"
                        defaultValue={agent.name}
                        maxLength={80}
                        errors={aiState.errors?.name}
                      />
                      <div className="flex flex-col gap-1.5">
                        <label
                          htmlFor="cc-ai-language"
                          className="text-sm font-medium text-foreground"
                        >
                          Idioma
                        </label>
                        <input
                          id="cc-ai-language"
                          name="language"
                          defaultValue={agent.language}
                          maxLength={30}
                          className={INPUT_CLASS}
                        />
                        {aiState.errors?.language ? (
                          <p className="text-xs text-destructive">{aiState.errors.language[0]}</p>
                        ) : null}
                      </div>
                      <StepTextarea
                        id="cc-ai-personality"
                        label="Personalidade"
                        name="personality"
                        defaultValue={agent.personality}
                        rows={2}
                        maxLength={200}
                        errors={aiState.errors?.personality}
                      />
                      <StepTextarea
                        id="cc-ai-tone"
                        label="Tom de voz"
                        name="tone"
                        defaultValue={agent.tone}
                        rows={2}
                        maxLength={200}
                        errors={aiState.errors?.tone}
                      />
                      <StepTextarea
                        id="cc-ai-objective"
                        label="Objetivo da assistente"
                        name="objective"
                        defaultValue={agent.objective}
                        rows={3}
                        maxLength={1000}
                        errors={aiState.errors?.objective}
                      />
                      <div className="flex flex-col justify-end gap-2">
                        <div className="flex flex-col gap-1.5">
                          <label
                            htmlFor="cc-ai-length"
                            className="text-sm font-medium text-foreground"
                          >
                            Tamanho das respostas
                          </label>
                          <select
                            id="cc-ai-length"
                            name="responseLength"
                            defaultValue={agent.responseLength}
                            className={`${INPUT_CLASS} h-10`}
                          >
                            <option value="curto">Curtas (1 a 2 frases)</option>
                            <option value="medio">Médias (1 a 3 parágrafos)</option>
                            <option value="longo">Longas (detalhadas)</option>
                          </select>
                        </div>
                        <label className="flex items-center gap-2 text-sm text-foreground">
                          <input
                            type="checkbox"
                            name="useEmojis"
                            defaultChecked={agent.useEmojis}
                            className="size-4 accent-primary"
                          />
                          Usar emojis com moderação
                        </label>
                      </div>
                      <StepTextarea
                        id="cc-ai-greeting"
                        label="Saudação da IA (início do atendimento)"
                        name="aiGreeting"
                        defaultValue={overview.ai.aiGreeting ?? ''}
                        rows={2}
                        maxLength={500}
                        placeholder='Ex.: "Olá! Bem-vindo à Clínica Vida. Como posso ajudar?"'
                        errors={aiState.errors?.aiGreeting}
                      />
                      <StepTextarea
                        id="cc-ai-presentation"
                        label="Apresentação da empresa"
                        name="aiPresentation"
                        defaultValue={overview.ai.aiPresentation ?? ''}
                        rows={3}
                        maxLength={2000}
                        placeholder="O que a IA deve dizer ao descrever a empresa…"
                        errors={aiState.errors?.aiPresentation}
                      />
                      <div className="sm:col-span-2">
                        <StepTextarea
                          id="cc-ai-handoff"
                          label="Regras de encaminhamento para humano"
                          name="humanTransferRules"
                          defaultValue={overview.ai.humanTransferRules ?? ''}
                          rows={2}
                          maxLength={2000}
                          placeholder='Ex.: "Encaminhe reclamações, pedidos de cancelamento e urgências."'
                          errors={aiState.errors?.humanTransferRules}
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      Salvar e continuar
                    </button>
                  </form>
                )}

                {step === 2 && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-card/60 p-4">
                      <ShoppingBag className="size-5 text-primary" aria-hidden="true" />
                      <span className="text-sm">
                        <strong className="text-foreground">
                          {overview.counts.services} serviço
                          {overview.counts.services === 1 ? '' : 's'}
                        </strong>{' '}
                        e{' '}
                        <strong className="text-foreground">
                          {overview.counts.products} produto
                          {overview.counts.products === 1 ? '' : 's'}
                        </strong>{' '}
                        ativos no catálogo.
                      </span>
                    </div>
                    <ul className="space-y-2">
                      <RequirementChip
                        met={overview.requirements.services}
                        label={COMPANY_CONFIG_REQUIREMENT_LABELS.services}
                      />
                    </ul>
                    <Link
                      href="/painel/agenda/servicos"
                      onClick={() => tryClose()}
                      className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      Gerenciar serviços e produtos
                      <ArrowRight className="size-4" aria-hidden="true" />
                    </Link>
                  </div>
                )}

                {step === 3 && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-card/60 p-4">
                      <CalendarClock className="size-5 text-primary" aria-hidden="true" />
                      <span className="text-sm">
                        <strong className="text-foreground">
                          {overview.counts.agendaWindows} janela
                          {overview.counts.agendaWindows === 1 ? '' : 's'}
                        </strong>{' '}
                        de atendimento e{' '}
                        <strong className="text-foreground">
                          {overview.counts.professionals} profissional
                          {overview.counts.professionals === 1 ? '' : 'is'}
                        </strong>{' '}
                        cadastrados.
                      </span>
                    </div>
                    <ul className="space-y-2">
                      <RequirementChip
                        met={overview.requirements.agenda}
                        label={COMPANY_CONFIG_REQUIREMENT_LABELS.agenda}
                      />
                    </ul>
                    <div className="flex flex-wrap gap-3">
                      <Link
                        href="/painel/agenda/configuracoes"
                        onClick={() => tryClose()}
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        Regras de agendamento
                        <ArrowRight className="size-4" aria-hidden="true" />
                      </Link>
                      <Link
                        href="/painel/agenda/disponibilidade"
                        onClick={() => tryClose()}
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        Horários de atendimento
                        <ArrowRight className="size-4" aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                )}

                {step === 4 && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-card/60 p-4">
                      <HelpCircle className="size-5 text-primary" aria-hidden="true" />
                      <span className="text-sm">
                        <strong className="text-foreground">{overview.counts.faqItems}</strong>{' '}
                        pergunta
                        {overview.counts.faqItems === 1 ? '' : 's'} na FAQ — a IA responde por elas.
                      </span>
                    </div>
                    <ul className="space-y-2">
                      <RequirementChip
                        met={overview.requirements.faq}
                        label={COMPANY_CONFIG_REQUIREMENT_LABELS.faq}
                      />
                    </ul>

                    {overview.faq.length > 0 && (
                      <ul className="max-h-40 space-y-1.5 overflow-y-auto rounded-xl border border-border/60 bg-card/60 p-3">
                        {overview.faq.map((item) => (
                          <li key={item.id} className="truncate text-sm text-muted-foreground">
                            • {item.question}
                          </li>
                        ))}
                      </ul>
                    )}

                    <form
                      action={faqAction}
                      noValidate
                      className="space-y-3 rounded-xl border border-border/60 bg-card/60 p-4"
                    >
                      <p className="text-sm font-medium text-foreground">
                        Adicionar pergunta frequente
                      </p>
                      {faqState.message ? (
                        <Banner tone={faqState.ok ? 'success' : 'destructive'}>
                          {faqState.message}
                        </Banner>
                      ) : null}
                      <StepField
                        id="cc-faq-q"
                        label="Pergunta"
                        name="question"
                        defaultValue=""
                        maxLength={300}
                        errors={faqState.errors?.question}
                      />
                      <StepTextarea
                        id="cc-faq-a"
                        label="Resposta"
                        name="answer"
                        defaultValue=""
                        rows={2}
                        maxLength={2000}
                        errors={faqState.errors?.answer}
                      />
                      <button
                        type="submit"
                        className="inline-flex h-9 items-center justify-center rounded-lg border border-border px-3 text-sm font-medium text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        Adicionar à FAQ
                      </button>
                    </form>

                    <Link
                      href="/painel/ia/conhecimento"
                      onClick={() => tryClose()}
                      className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      Abrir editor completo da FAQ
                      <ArrowRight className="size-4" aria-hidden="true" />
                    </Link>
                  </div>
                )}

                {step === 5 && (
                  <div className="space-y-5">
                    <form action={completeAction} noValidate className="space-y-4">
                      {completeState.message ? (
                        <Banner tone={completeState.ok ? 'success' : 'destructive'}>
                          {completeState.message}
                        </Banner>
                      ) : null}

                      <div className="space-y-2 rounded-xl border border-border/60 bg-card/60 p-4">
                        <p className="text-sm font-medium text-foreground">Revisão</p>
                        <dl className="space-y-1 text-sm text-muted-foreground">
                          <div className="flex gap-2">
                            <dt className="w-28 shrink-0">Segmento:</dt>
                            <dd className="truncate text-foreground">
                              {overview.identity.segment ?? '—'}
                            </dd>
                          </div>
                          <div className="flex gap-2">
                            <dt className="w-28 shrink-0">Contato:</dt>
                            <dd className="truncate text-foreground">
                              {[overview.identity.phone, overview.identity.email]
                                .filter(Boolean)
                                .join(' · ') || '—'}
                            </dd>
                          </div>
                          <div className="flex gap-2">
                            <dt className="w-28 shrink-0">Endereço:</dt>
                            <dd className="truncate text-foreground">
                              {[
                                overview.identity.address,
                                overview.identity.city,
                                overview.identity.state,
                              ]
                                .filter(Boolean)
                                .join(', ') || '—'}
                            </dd>
                          </div>
                          <div className="flex gap-2">
                            <dt className="w-28 shrink-0">Assistente:</dt>
                            <dd className="truncate text-foreground">{agent.name}</dd>
                          </div>
                          <div className="flex gap-2">
                            <dt className="w-28 shrink-0">Catálogo:</dt>
                            <dd className="truncate text-foreground">
                              {overview.counts.services} serviço
                              {overview.counts.services === 1 ? '' : 's'}
                              {overview.counts.products > 0
                                ? `, ${overview.counts.products} produto${overview.counts.products === 1 ? '' : 's'}`
                                : ''}
                            </dd>
                          </div>
                          <div className="flex gap-2">
                            <dt className="w-28 shrink-0">FAQ:</dt>
                            <dd className="truncate text-foreground">
                              {overview.counts.faqItems} pergunta
                              {overview.counts.faqItems === 1 ? '' : 's'}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
                        <p className="text-sm font-medium text-foreground">
                          Requisitos para concluir
                        </p>
                        <ul className="mt-2 space-y-2">
                          <RequirementChip
                            met={overview.requirements.segment}
                            label={COMPANY_CONFIG_REQUIREMENT_LABELS.segment}
                          />
                          <RequirementChip
                            met={overview.requirements.services}
                            label={COMPANY_CONFIG_REQUIREMENT_LABELS.services}
                          />
                          <RequirementChip
                            met={overview.requirements.agenda}
                            label={COMPANY_CONFIG_REQUIREMENT_LABELS.agenda}
                          />
                          <RequirementChip
                            met={overview.requirements.faq}
                            label={COMPANY_CONFIG_REQUIREMENT_LABELS.faq}
                          />
                        </ul>
                        <p className="mt-2 text-xs text-muted-foreground">
                          Só o botão abaixo marca a configuração como completa — fechar o modal
                          nunca conclui.
                        </p>
                      </div>

                      <button
                        type="submit"
                        className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        <Check className="size-4" aria-hidden="true" />
                        Concluir configuração
                      </button>
                    </form>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Rodapé: navegação entre passos */}
          {!showDiscard && !completedThisSession && (
            <div className="flex items-center justify-between gap-3 border-t border-border/60 px-5 py-4 sm:px-6">
              <button
                type="button"
                onClick={() => tryGoTo(step - 1)}
                disabled={step === 0}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
                Voltar
              </button>
              {step < STEPS.length - 1 && (
                <button
                  type="button"
                  onClick={handleContinue}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  Continuar
                  <ArrowRight className="size-4" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
