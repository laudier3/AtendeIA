'use client';

import { useEffect, useMemo, useState } from 'react';
import { CalendarX2, Check, Loader2, RefreshCw } from 'lucide-react';
import { Button, cn } from '@smartatende/ui';

import type { ClientAppointmentView } from '@/lib/agenda/client-booking';

/**
 * Tela "meu agendamento" (link seguro por token): mostra o horário e
 * permite remarcar (nova data/horário com as MESMAS regras da empresa) e
 * cancelar — tudo confirmado com mensagem clara, sem login.
 */

type ApiAppointment = ClientAppointmentView;

function dateLabel(dateStr: string): string {
  return new Date(`${dateStr}T12:00:00`).toLocaleDateString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}

function bookingDays(): string[] {
  const days: string[] = [];
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  for (let i = 0; i < 21; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);
    days.push(
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
        date.getDate(),
      ).padStart(2, '0')}`,
    );
  }
  return days;
}

export function ClientAppointmentManager({ initial }: { initial: ApiAppointment }) {
  const [appointment, setAppointment] = useState<ApiAppointment>(initial);
  const [mode, setMode] = useState<'view' | 'reschedule'>('view');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [slotsResult, setSlotsResult] = useState<{
    key: string;
    slots: string[];
    reasons: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const days = useMemo(() => bookingDays(), []);

  // Horários livres da nova data (mesmo endpoint do link público — a
  // empresa é o dono das regras de antecedência/bloqueio/grade). Estado
  // DERIVADO: loading = ainda não chegou resposta da chave atual.
  const slotsKey = `${date}|${appointment.serviceId ?? ''}|${appointment.professionalId ?? ''}`;
  const loadingSlots =
    mode === 'reschedule' && date !== '' && (slotsResult === null || slotsResult.key !== slotsKey);
  const slots =
    !loadingSlots && slotsResult !== null && slotsResult.key === slotsKey ? slotsResult.slots : [];
  const reasons =
    !loadingSlots && slotsResult !== null && slotsResult.key === slotsKey
      ? slotsResult.reasons
      : [];

  useEffect(() => {
    if (mode !== 'reschedule' || !date) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ date });
    if (appointment.serviceId) params.set('serviceId', appointment.serviceId);
    if (appointment.professionalId) params.set('professionalId', appointment.professionalId);
    fetch(`/api/public/agendar/${appointment.tenantSlug}?${params}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`slots ${response.status}`);
        const json = (await response.json()) as { slots: string[]; reasons: string[] };
        setSlotsResult({ key: slotsKey, slots: json.slots, reasons: json.reasons ?? [] });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setSlotsResult({
          key: slotsKey,
          slots: [],
          reasons: ['Não foi possível carregar os horários. Tente de novo.'],
        });
      });
    return () => controller.abort();
  }, [
    mode,
    date,
    slotsKey,
    appointment.tenantSlug,
    appointment.serviceId,
    appointment.professionalId,
  ]);

  async function post(action: 'cancel' | 'reschedule', extra?: Record<string, string>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`/api/public/agendar/meu/${appointment.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const json = (await response.json()) as {
        ok?: boolean;
        error?: string;
        appointment?: ApiAppointment;
      };
      if (!response.ok || !json.ok) {
        setError(json.error ?? 'Não foi possível concluir. Tente de novo em instantes.');
        return;
      }
      if (action === 'cancel') {
        setAppointment((current) => ({ ...current, status: 'CANCELLED' }));
        setMessage(
          'Agendamento cancelado. Se precisar de outro horário, é só agendar de novo pelo link da empresa.',
        );
      } else {
        // Remarcou: recarrega o estado (o token continua o MESMO).
        const updated = await fetch(`/api/public/agendar/meu/${appointment.token}`).then(
          (response) => response.json(),
        );
        setAppointment((updated as { appointment: ApiAppointment }).appointment);
        setMode('view');
        setMessage('Horário remarcado com sucesso!');
      }
    } catch {
      setError('Não foi possível concluir. Verifique sua internet e tente de novo.');
    } finally {
      setBusy(false);
    }
  }

  const cancelled = appointment.status === 'CANCELLED';
  const doneStatus = appointment.status === 'COMPLETED' || appointment.status === 'NO_SHOW';

  return (
    <div className="space-y-4 pb-10">
      <header className="text-center">
        <h1 className="text-xl font-bold tracking-tight">Meu agendamento</h1>
        <p className="mt-1 text-sm text-muted-foreground">{appointment.tenantName}</p>
      </header>

      {message ? (
        <p
          role="status"
          className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-primary"
        >
          {message}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}

      <dl className="space-y-2 rounded-2xl border border-border/70 bg-card p-4 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Serviço</dt>
          <dd className="font-medium">{appointment.serviceName ?? '—'}</dd>
        </div>
        {appointment.professionalName ? (
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Profissional</dt>
            <dd className="font-medium">{appointment.professionalName}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Data</dt>
          <dd className="font-medium">{dateLabel(appointment.date)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Horário</dt>
          <dd className="font-medium">{appointment.time}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Situação</dt>
          <dd className="font-medium">
            {cancelled
              ? 'Cancelado'
              : appointment.status === 'PENDING'
                ? 'Aguardando confirmação da empresa'
                : doneStatus
                  ? 'Atendimento realizado'
                  : 'Confirmado'}
          </dd>
        </div>
      </dl>

      {mode === 'view' && !cancelled && !doneStatus ? (
        <div className="grid grid-cols-2 gap-3">
          <Button
            type="button"
            size="lg"
            variant="outline"
            className="h-12"
            onClick={() => setMode('reschedule')}
          >
            <RefreshCw className="size-4" data-icon="inline-start" aria-hidden="true" />
            Remarcar
          </Button>
          <Button
            type="button"
            size="lg"
            variant="ghost"
            className="h-12 text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => post('cancel')}
            disabled={busy}
          >
            {busy ? (
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
            ) : (
              <CalendarX2 className="size-4" data-icon="inline-start" aria-hidden="true" />
            )}
            Cancelar
          </Button>
        </div>
      ) : null}

      {mode === 'reschedule' ? (
        <section aria-label="Remarcar" className="space-y-3">
          <h2 className="text-sm font-semibold tracking-tight">Escolha o novo dia</h2>
          <div className="grid grid-cols-4 gap-2">
            {days.map((day) => (
              <button
                key={day}
                type="button"
                onClick={() => {
                  setDate(day);
                  setTime('');
                }}
                className={cn(
                  'rounded-xl border px-1 py-3 text-center text-xs transition-colors',
                  date === day
                    ? 'border-primary bg-primary/8 ring-2 ring-primary/40'
                    : 'border-border/70 hover:border-primary/50',
                )}
              >
                {dateLabel(day).split(',')[0]}
                <span className="mt-0.5 block font-semibold">
                  {dateLabel(day).split(',').slice(1).join(',')}
                </span>
              </button>
            ))}
          </div>

          {date ? (
            loadingSlots ? (
              <p className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 p-6 text-sm text-muted-foreground">
                <Loader2 className="animate-spin" aria-hidden="true" />
                Carregando horários…
              </p>
            ) : slots.length > 0 ? (
              <>
                <h2 className="text-sm font-semibold tracking-tight">Escolha o novo horário</h2>
                <div className="grid grid-cols-3 gap-2">
                  {slots.map((slot) => (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => setTime(slot)}
                      className={cn(
                        'rounded-xl border py-3 text-center text-sm font-semibold transition-colors',
                        time === slot
                          ? 'border-primary bg-primary/8 ring-2 ring-primary/40'
                          : 'border-border/70 hover:border-primary/50',
                      )}
                    >
                      {slot}
                    </button>
                  ))}
                </div>
                <Button
                  type="button"
                  size="lg"
                  className="h-12 w-full"
                  disabled={!time || busy}
                  onClick={() => post('reschedule', { date, time })}
                >
                  {busy ? (
                    <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                  ) : (
                    <Check className="size-4" data-icon="inline-start" aria-hidden="true" />
                  )}
                  Confirmar novo horário
                </Button>
              </>
            ) : (
              <div className="space-y-2">
                <p className="rounded-xl border border-amber-300/40 bg-amber-300/10 p-3 text-sm text-amber-700 dark:text-amber-400">
                  Nenhum horário livre neste dia.
                </p>
                {reasons.length > 0 ? (
                  <ul className="space-y-1 rounded-xl border border-border/60 bg-card p-3 text-xs text-muted-foreground">
                    {reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )
          ) : null}

          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={() => {
              setMode('view');
              setDate('');
              setTime('');
              setSlotsResult(null);
            }}
          >
            Voltar
          </Button>
        </section>
      ) : null}
    </div>
  );
}
