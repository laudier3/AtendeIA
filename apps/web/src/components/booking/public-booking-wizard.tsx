'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, CalendarDays, Check, Clock3, Loader2, User } from 'lucide-react';
import { Badge, Button, cn } from '@smartatende/ui';

import { formatPrice } from '@/lib/format';
import type { PublicBookingInfo } from '@/lib/public-booking';

type Step = 'service' | 'professional' | 'date' | 'time' | 'details' | 'done';

type ConfirmedBooking = {
  date: string;
  time: string;
  serviceName: string;
  professionalName: string | null;
  /** Token do link "meu agendamento" (remarcar/cancelar sozinho). */
  clientToken: string;
};

const CARD_CLASS =
  'w-full rounded-2xl border bg-card p-4 text-left transition-colors focus-visible:ring-3 focus-visible:ring-ring/40';
const SELECTED_CLASS = 'border-primary bg-primary/8 ring-2 ring-primary/40';
const IDLE_CLASS = 'border-border/70 hover:border-primary/50';

/** Formata 'YYYY-MM-DD' como "seg., 5 de jan." (Brasília, sem fuso errado). */
function dateLabel(dateStr: string): string {
  const date = new Date(`${dateStr}T12:00:00`);
  return date.toLocaleDateString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

/** Dias oferecidos a partir de hoje (Brasília), respeitando o horizonte. */
function bookingDays(maxDaysAhead: number): string[] {
  const days: string[] = [];
  const now = new Date();
  const today = new Date(now.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const limit = maxDaysAhead > 0 ? maxDaysAhead + 1 : 31;
  for (let i = 0; i < limit; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    days.push(`${year}-${month}-${day}`);
  }
  return days;
}

/**
 * Assistente do link público de agendamento — fluxo por etapas em tela
 * cheia no celular (serviço → profissional → dia → horário → dados →
 * confirmado). Sem login, sem baixar aplicativo; botões grandes para o
 * polegar e motivo explícito quando não há horário.
 */
export function PublicBookingWizard({ info }: { info: PublicBookingInfo }) {
  const [step, setStep] = useState<Step>('service');
  const [serviceId, setServiceId] = useState<string>(
    info.services.length === 1 ? (info.services[0]?.id ?? '') : '',
  );
  const [professionalId, setProfessionalId] = useState<string>(
    info.professionals.length === 1 ? (info.professionals[0]?.id ?? '') : '',
  );
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [name, setName] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ConfirmedBooking | null>(null);

  const [slotsResult, setSlotsResult] = useState<{
    key: string;
    slots: string[];
    reasons: string[];
    error: boolean;
  } | null>(null);
  const slotFetchRef = useRef<AbortController | null>(null);

  const days = useMemo(() => bookingDays(info.settings.maxDaysAhead), [info.settings.maxDaysAhead]);

  // Horários livres da data escolhida (com o motivo quando vazio).
  // Estado DERIVADO: loading = ainda não chegou resposta da chave atual.
  const slotKey = `${date}|${serviceId}|${professionalId}`;
  const loadingSlots = date !== '' && (slotsResult === null || slotsResult.key !== slotKey);
  const slots =
    !loadingSlots && slotsResult !== null && slotsResult.key === slotKey ? slotsResult.slots : [];
  const slotReasons =
    !loadingSlots && slotsResult !== null && slotsResult.key === slotKey ? slotsResult.reasons : [];
  const slotsError =
    !loadingSlots && slotsResult !== null && slotsResult.key === slotKey
      ? slotsResult.error
      : false;

  useEffect(() => {
    if (!date) return;
    slotFetchRef.current?.abort();
    const controller = new AbortController();
    slotFetchRef.current = controller;
    const params = new URLSearchParams({ date });
    if (serviceId) params.set('serviceId', serviceId);
    if (professionalId) params.set('professionalId', professionalId);
    fetch(`/api/public/agendar/${info.slug}?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`slots ${response.status}`);
        const json = (await response.json()) as {
          slots: string[];
          reasons: string[];
        };
        setSlotsResult({
          key: slotKey,
          slots: json.slots,
          reasons: json.reasons ?? [],
          error: false,
        });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setSlotsResult({ key: slotKey, slots: [], reasons: [], error: true });
      });
    return () => controller.abort();
  }, [date, serviceId, professionalId, info.slug, slotKey]);

  const service = info.services.find((item) => item.id === serviceId) ?? null;
  const professional = info.professionals.find((item) => item.id === professionalId) ?? null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`/api/public/agendar/${info.slug}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serviceId,
          ...(professionalId ? { professionalId } : {}),
          date,
          time,
          name,
          whatsapp,
          website: '', // honeypot anti-bot (humanos nunca preenchem)
        }),
      });
      const json = (await response.json()) as {
        ok?: boolean;
        appointment?: ConfirmedBooking;
        error?: string;
      };
      if (!response.ok || !json.ok) {
        setError(json.error ?? 'Não foi possível concluir. Tente de novo em instantes.');
        return;
      }
      setDone(json.appointment ?? null);
    } catch {
      setError('Não foi possível concluir. Verifique sua internet e tente de novo.');
    } finally {
      setSubmitting(false);
    }
  }

  // ── Tela de confirmação ─────────────────────────────────────────────
  if (done) {
    return (
      <div className="rounded-2xl border border-primary/30 bg-primary/8 p-6 text-center">
        <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Check className="size-6" aria-hidden="true" />
        </span>
        <h2 className="mt-4 text-lg font-bold tracking-tight">Agendamento recebido!</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {info.settings.requireClientConfirmation
            ? 'A empresa vai confirmar seu horário pelo WhatsApp em instantes.'
            : 'Seu horário já está reservado.'}
        </p>
        <dl className="mt-5 space-y-2 rounded-xl border border-border/60 bg-card p-4 text-left text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Serviço</dt>
            <dd className="font-medium">{done.serviceName}</dd>
          </div>
          {done.professionalName ? (
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Profissional</dt>
              <dd className="font-medium">{done.professionalName}</dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Data</dt>
            <dd className="font-medium">{dateLabel(done.date)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Horário</dt>
            <dd className="font-medium">{done.time}</dd>
          </div>
        </dl>
        <div className="mt-4 rounded-xl border border-border/60 bg-card p-4 text-left text-xs text-muted-foreground">
          <p className="font-medium text-foreground">Precisa remarcar ou cancelar?</p>
          <p className="mt-1">Use o seu link seguro (pode guardar ou compartilhar):</p>
          <p className="mt-1.5 break-all font-mono text-[11px] text-primary">
            https://smartatende.com/agendar/{info.slug}/meu/{done.clientToken}
          </p>
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          Guarde este horário — se precisar de ajuda, fale com a empresa pelo WhatsApp.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4 pb-28">
      {/* Barra de progresso simples */}
      <div className="flex items-center gap-1.5" aria-hidden="true">
        {(['service', 'professional', 'date', 'time', 'details'] as const).map((item, index) => {
          const order = ['service', 'professional', 'date', 'time', 'details'];
          const current = order.indexOf(step);
          const state = index < current ? 'done' : index === current ? 'now' : 'todo';
          return (
            <span
              key={item}
              className={cn(
                'h-1.5 flex-1 rounded-full transition-colors',
                state === 'done' && 'bg-primary',
                state === 'now' && 'bg-primary/60',
                state === 'todo' && 'bg-border',
              )}
            />
          );
        })}
      </div>

      {step === 'service' ? (
        <section aria-label="Escolha o serviço">
          <h2 className="mb-3 text-sm font-semibold tracking-tight">Escolha o serviço</h2>
          <ul className="space-y-2">
            {info.services.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => setServiceId(item.id)}
                  className={cn(CARD_CLASS, serviceId === item.id ? SELECTED_CLASS : IDLE_CLASS)}
                >
                  <span className="flex items-center justify-between gap-3">
                    <span className="font-medium">{item.name}</span>
                    <span className="shrink-0 text-sm font-semibold text-primary">
                      {item.priceCents !== null ? formatPrice(item.priceCents) : 'sob consulta'}
                    </span>
                  </span>
                  {item.description ? (
                    <span className="mt-1 line-clamp-2 block text-xs text-muted-foreground">
                      {item.description}
                    </span>
                  ) : null}
                  {item.durationMinutes !== null ? (
                    <Badge className="mt-2">
                      <Clock3 className="size-3" data-icon="inline-start" aria-hidden="true" />
                      {item.durationMinutes} min
                    </Badge>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
          <BottomAction
            disabled={!serviceId}
            onClick={() => setStep(info.professionals.length > 1 ? 'professional' : 'date')}
            label="Continuar"
          />
        </section>
      ) : null}

      {step === 'professional' ? (
        <section aria-label="Escolha o profissional">
          <h2 className="mb-3 text-sm font-semibold tracking-tight">Com quem você prefere?</h2>
          <ul className="space-y-2">
            {info.professionals.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => setProfessionalId(item.id)}
                  className={cn(
                    CARD_CLASS,
                    professionalId === item.id ? SELECTED_CLASS : IDLE_CLASS,
                  )}
                >
                  <span className="flex items-center gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <User className="size-4" aria-hidden="true" />
                    </span>
                    <span className="font-medium">{item.name}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <BottomAction
            disabled={!professionalId}
            onClick={() => setStep('date')}
            label="Continuar"
          />
        </section>
      ) : null}

      {step === 'date' ? (
        <section aria-label="Escolha o dia">
          <h2 className="mb-3 text-sm font-semibold tracking-tight">Escolha o dia</h2>
          <div className="grid grid-cols-4 gap-2">
            {days.map((day) => (
              <button
                key={day}
                type="button"
                onClick={() => {
                  setDate(day);
                  setTime('');
                  setStep('time');
                }}
                className={cn(
                  'rounded-xl border px-2 py-3 text-center transition-colors',
                  date === day ? SELECTED_CLASS : IDLE_CLASS,
                )}
              >
                <span className="block text-[11px] capitalize text-muted-foreground">
                  {dateLabel(day).split(',')[0]}
                </span>
                <span className="mt-0.5 block text-sm font-semibold">
                  {dateLabel(day).split(',').slice(1).join(',')}
                </span>
              </button>
            ))}
          </div>
          <BottomAction onClick={() => setStep('service')} label="Voltar" ghost />
        </section>
      ) : null}

      {step === 'time' ? (
        <section aria-label="Escolha o horário">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-tight">Horários de {dateLabel(date)}</h2>
            <button
              type="button"
              onClick={() => setStep('date')}
              className="flex items-center gap-1 text-xs font-medium text-primary"
            >
              <CalendarDays className="size-3.5" aria-hidden="true" />
              Trocar dia
            </button>
          </div>
          {loadingSlots ? (
            <p className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 p-8 text-sm text-muted-foreground">
              <Loader2 className="animate-spin" aria-hidden="true" />
              Carregando horários…
            </p>
          ) : slotsError ? (
            <p className="rounded-xl border border-dashed border-border/60 p-6 text-center text-sm text-muted-foreground">
              Não foi possível carregar os horários. Tente de novo.
            </p>
          ) : slots.length === 0 ? (
            <div className="space-y-2">
              <p className="rounded-xl border border-amber-300/40 bg-amber-300/10 p-4 text-sm text-amber-700 dark:text-amber-400">
                Nenhum horário livre neste dia.
              </p>
              {slotReasons.length > 0 ? (
                <ul className="space-y-1 rounded-xl border border-border/60 bg-card p-4 text-xs text-muted-foreground">
                  {slotReasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              ) : null}
              <WaitlistForm
                slug={info.slug}
                date={date}
                serviceId={serviceId}
                professionalId={professionalId}
              />
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {slots.map((slot) => (
                <button
                  key={slot}
                  type="button"
                  onClick={() => {
                    setTime(slot);
                    setStep('details');
                  }}
                  className={cn(
                    'rounded-xl border py-3 text-center text-sm font-semibold transition-colors',
                    time === slot ? SELECTED_CLASS : IDLE_CLASS,
                  )}
                >
                  {slot}
                </button>
              ))}
            </div>
          )}
          <BottomAction onClick={() => setStep('date')} label="Voltar" ghost />
        </section>
      ) : null}

      {step === 'details' ? (
        <section aria-label="Seus dados">
          <h2 className="mb-3 text-sm font-semibold tracking-tight">Confirme seus dados</h2>
          <dl className="mb-4 space-y-1.5 rounded-xl border border-border/60 bg-card p-4 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Serviço</dt>
              <dd className="font-medium">{service?.name}</dd>
            </div>
            {professional ? (
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">Profissional</dt>
                <dd className="font-medium">{professional.name}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Data</dt>
              <dd className="font-medium">{dateLabel(date)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Horário</dt>
              <dd className="font-medium">{time}</dd>
            </div>
          </dl>
          <div className="space-y-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              Seu nome *
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                minLength={2}
                maxLength={80}
                autoComplete="name"
                placeholder="Como podemos te chamar?"
                className="h-12 w-full rounded-xl border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              Seu WhatsApp (com DDD) *
              <input
                value={whatsapp}
                onChange={(event) => setWhatsapp(event.target.value)}
                required
                inputMode="tel"
                autoComplete="tel"
                placeholder="(11) 99999-8888"
                className="h-12 w-full rounded-xl border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30"
              />
            </label>
          </div>
          {error ? (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}
          <BottomAction
            submit
            disabled={submitting}
            label={
              submitting ? (
                <>
                  <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                  Confirmando…
                </>
              ) : (
                'Confirmar agendamento'
              )
            }
          />
        </section>
      ) : null}
    </form>
  );
}

/** Botão principal fixo na base (alcance do polegar, padrão de app). */
function BottomAction({
  label,
  onClick,
  disabled,
  submit,
  ghost,
}: {
  label: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  submit?: boolean;
  ghost?: boolean;
}) {
  const content = (
    <>
      {!submit && ghost ? <ArrowLeft data-icon="inline-start" aria-hidden="true" /> : null}
      {label}
      {!submit && !ghost ? <ArrowRight data-icon="inline-end" aria-hidden="true" /> : null}
    </>
  );
  return (
    <div className="fixed inset-x-0 bottom-0 z-10 border-t border-border/60 bg-background/95 px-4 py-3 backdrop-blur">
      <div className="mx-auto w-full max-w-md">
        <Button
          type={submit ? 'submit' : 'button'}
          size="lg"
          className="h-12 w-full text-base"
          variant={ghost ? 'ghost' : 'default'}
          disabled={disabled}
          onClick={onClick}
        >
          {content}
        </Button>
      </div>
    </div>
  );
}

/** Lista de espera: nome + WhatsApp; quando um horário da data é
 * cancelado, o cliente é avisado pelo WhatsApp da empresa. */
function WaitlistForm({
  slug,
  date,
  serviceId,
  professionalId,
}: {
  slug: string;
  date: string;
  serviceId: string;
  professionalId: string;
}) {
  const [name, setName] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`/api/public/agendar/${slug}/waitlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serviceId: serviceId || undefined,
          professionalId: professionalId || undefined,
          date,
          name,
          whatsapp,
          website: '', // honeypot anti-bot
        }),
      });
      const json = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !json.ok) {
        setError(json.error ?? 'Não foi possível entrar na lista. Tente de novo.');
        return;
      }
      setJoined(true);
    } catch {
      setError('Não foi possível entrar na lista. Verifique sua internet.');
    } finally {
      setSubmitting(false);
    }
  }

  if (joined) {
    return (
      <p
        role="status"
        className="rounded-xl border border-primary/30 bg-primary/10 p-4 text-sm text-primary"
      >
        Você entrou na lista de espera! Se surgir um horário neste dia, avisamos pelo WhatsApp.
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-2 rounded-xl border border-border/60 bg-card p-4">
      <p className="text-sm font-medium">Quer ser avisado se surgir horário neste dia?</p>
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        required
        minLength={2}
        maxLength={80}
        placeholder="Seu nome"
        aria-label="Seu nome"
        className="h-11 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none focus:border-ring focus:ring-3 focus:ring-ring/30"
      />
      <input
        value={whatsapp}
        onChange={(event) => setWhatsapp(event.target.value)}
        required
        inputMode="tel"
        placeholder="Seu WhatsApp com DDD"
        aria-label="Seu WhatsApp com DDD"
        className="h-11 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none focus:border-ring focus:ring-3 focus:ring-ring/30"
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" size="sm" variant="outline" className="w-full" disabled={submitting}>
        {submitting ? (
          <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
        ) : null}
        Entrar na lista de espera
      </Button>
    </form>
  );
}
