'use client';

import { useActionState } from 'react';
import { Loader2, Lock } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { saveAgendaSettingsAction, type AgendaSettingsState } from '@/app/actions/agenda';
import { Banner } from '@/components/auth/fields';
import type { AgendaSettingsView } from '@/lib/agenda/scheduling-core';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

/**
 * Configurações da agenda (regras globais): duração padrão, intervalo,
 * antecedência mínima, horizonte máximo, confirmação pelo cliente,
 * permissões de cancelar/remarcar da IA, auto-vínculo de profissional e
 * mensagens de confirmação/cancelamento. Uma linha por tenant (upsert na
 * lib) — a mesma que a IA lê ao agendar no WhatsApp.
 */
export function SettingsForm({
  settings,
  canEdit,
}: {
  settings: AgendaSettingsView;
  canEdit: boolean;
}) {
  const [state, action, isPending] = useActionState<AgendaSettingsState, FormData>(
    saveAgendaSettingsAction,
    {},
  );

  return (
    <form action={action} noValidate className="space-y-4">
      <fieldset disabled={!canEdit} className="space-y-4 disabled:opacity-60">
        {/* Regras de agendamento */}
        <section
          aria-label="Regras de agendamento"
          className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
        >
          <h3 className="text-base font-semibold tracking-tight">Regras de agendamento</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Regras globais — a IA e o painel usam as mesmas. Serviços e profissionais podem
            sobrescrever duração e intervalo.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Duração padrão (min)
              </span>
              <select
                name="defaultDurationMinutes"
                defaultValue={settings.defaultDurationMinutes}
                className={`${INPUT_CLASS} w-full`}
              >
                {[30, 60, 90, 120, 180, 240].map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Intervalo entre agendamentos (min)
              </span>
              <select
                name="defaultGapMinutes"
                defaultValue={settings.defaultGapMinutes}
                className={`${INPUT_CLASS} w-full`}
              >
                {[0, 10, 15, 30, 60].map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes === 0 ? 'Sem intervalo' : `${minutes}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Antecedência mínima (min)
              </span>
              <input
                type="number"
                name="minLeadMinutes"
                min={0}
                max={2880}
                defaultValue={settings.minLeadMinutes}
                className={`${INPUT_CLASS} w-full`}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Horizonte máximo (dias)
              </span>
              <input
                type="number"
                name="maxDaysAhead"
                min={0}
                max={365}
                defaultValue={settings.maxDaysAhead}
                className={`${INPUT_CLASS} w-full`}
              />
            </label>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Antecedência 0 = pode marcar para já · Horizonte 0 = sem limite de dias à frente.
          </p>
        </section>

        {/* Lembretes de agendamento */}
        <section
          aria-label="Lembretes"
          className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
        >
          <h3 className="text-base font-semibold tracking-tight">Lembretes pelo WhatsApp</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            O cliente recebe um lembrete automático antes do horário, pelo número conectado. Você
            pode configurar até dois avisos (ex.: véspera e 2h antes).
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <ReminderSelect
              name="reminderBeforeMinutes1"
              defaultValue={settings.reminderBeforeMinutes1}
              label="Lembrete 1"
            />
            <ReminderSelect
              name="reminderBeforeMinutes2"
              defaultValue={settings.reminderBeforeMinutes2}
              label="Lembrete 2"
            />
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Desligado por padrão: os lembretes só saem quando você escolhe um horário aqui. Fora da
            janela de conversa da Meta, o envio depende de template aprovado na conta dela.
          </p>
        </section>

        {/* Confirmação e permissões da IA */}
        <section
          aria-label="Confirmação e permissões da IA"
          className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
        >
          <h3 className="text-base font-semibold tracking-tight">Confirmação e permissões da IA</h3>
          <div className="mt-4 space-y-3">
            <ToggleRow
              name="requireClientConfirmation"
              defaultChecked={settings.requireClientConfirmation}
              label="Confirmar agendamentos da IA antes"
              description="Agendamentos feitos pelo WhatsApp nascem como PENDENTE até a empresa confirmar. Desligado, a IA confirma na hora."
            />
            <ToggleRow
              name="aiCanCancel"
              defaultChecked={settings.aiCanCancel}
              label="IA pode cancelar agendamentos"
              description="Permite que o cliente cancele pelo WhatsApp conversando com a IA."
            />
            <ToggleRow
              name="aiCanReschedule"
              defaultChecked={settings.aiCanReschedule}
              label="IA pode remarcar agendamentos"
              description="Permite que o cliente remarcar pelo WhatsApp conversando com a IA."
            />
            <ToggleRow
              name="aiAutoAssignProfessional"
              defaultChecked={settings.aiAutoAssignProfessional}
              label="IA escolhe o profissional sozinha"
              description="Quando o cliente não escolhe, a IA vincula um profissional livre. Desligado, agenda sem profissional definido."
            />
          </div>
        </section>

        {/* Mensagens */}
        <section
          aria-label="Política e mensagens"
          className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
        >
          <h3 className="text-base font-semibold tracking-tight">Política e mensagens</h3>
          <div className="mt-4 space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Política de cancelamento e remarcação (opcional)
              </span>
              <textarea
                name="cancellationPolicy"
                rows={3}
                maxLength={2000}
                defaultValue={settings.cancellationPolicy ?? ''}
                placeholder="Ex.: cancelamento até 24h antes sem custo…"
                className={`${INPUT_CLASS} h-auto w-full resize-y py-2`}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  Mensagem de confirmação (opcional)
                </span>
                <textarea
                  name="confirmationMessage"
                  rows={3}
                  maxLength={1000}
                  defaultValue={settings.confirmationMessage ?? ''}
                  placeholder="Enviada quando o agendamento é confirmado."
                  className={`${INPUT_CLASS} h-auto w-full resize-y py-2`}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  Mensagem de cancelamento (opcional)
                </span>
                <textarea
                  name="cancellationMessage"
                  rows={3}
                  maxLength={1000}
                  defaultValue={settings.cancellationMessage ?? ''}
                  placeholder="Enviada quando um agendamento é cancelado."
                  className={`${INPUT_CLASS} h-auto w-full resize-y py-2`}
                />
              </label>
            </div>
          </div>
        </section>
      </fieldset>

      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}

      {canEdit ? (
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : (
            'Salvar configurações'
          )}
        </Button>
      ) : (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock className="size-3.5" aria-hidden="true" />
          Apenas Dono, Admin e Gerente podem alterar as configurações da agenda.
        </p>
      )}
    </form>
  );
}

/** Presets de lembrete em minutos (value vazio = desligado). */
const REMINDER_PRESETS = [
  { label: 'Desligado', value: '' },
  { label: '30 min antes', value: '30' },
  { label: '1 hora antes', value: '60' },
  { label: '2 horas antes', value: '120' },
  { label: '4 horas antes', value: '240' },
  { label: 'Na véspera (24h)', value: '1440' },
] as const;

function ReminderSelect({
  name,
  defaultValue,
  label,
}: {
  name: string;
  defaultValue: number | null;
  label: string;
}) {
  const current = defaultValue === null ? '' : String(defaultValue);
  const isPreset = REMINDER_PRESETS.some((preset) => preset.value === current);
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">{label}</span>
      <select
        name={name}
        defaultValue={isPreset ? current : ''}
        className={`${INPUT_CLASS} w-full`}
      >
        {REMINDER_PRESETS.map((preset) => (
          <option key={preset.label} value={preset.value}>
            {preset.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function ToggleRow({
  name,
  defaultChecked,
  label,
  description,
}: {
  name: string;
  defaultChecked: boolean;
  label: string;
  description: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border/60 bg-background/40 p-3">
      <input
        type="checkbox"
        name={name}
        value="true"
        defaultChecked={defaultChecked}
        className="mt-1 size-4 shrink-0 accent-primary"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}
