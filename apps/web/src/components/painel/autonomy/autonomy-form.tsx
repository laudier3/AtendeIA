'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@smartatende/ui';
import { AlertTriangle } from 'lucide-react';

import {
  killSwitchAction,
  saveAutonomyAction,
  type AutonomyFormState,
} from '@/app/actions/autonomy';
import { FormMessage } from '@/components/auth/fields';

const LEVELS = [
  {
    value: 'ASSISTED',
    title: 'Assistido',
    description: 'A IA analisa e recomenda. Você aprova cada campanha e cada acompanhamento.',
  },
  {
    value: 'SEMI',
    title: 'Semiautomático',
    description:
      'A IA planeja e prepara. Ao aprovar a estratégia, as campanhas são agendadas dentro dos seus limites.',
  },
  {
    value: 'AUTONOMOUS',
    title: 'Autônomo',
    description:
      'A IA executa estratégias dentro dos limites configurados (horários, teto diário). O kill switch para tudo na hora.',
  },
] as const;

const WEEKDAYS = [
  { value: 0, label: 'Dom' },
  { value: 1, label: 'Seg' },
  { value: 2, label: 'Ter' },
  { value: 3, label: 'Qua' },
  { value: 4, label: 'Qui' },
  { value: 5, label: 'Sex' },
  { value: 6, label: 'Sáb' },
] as const;

export function AutonomyForm({
  initial,
}: {
  initial: {
    level: 'ASSISTED' | 'SEMI' | 'AUTONOMOUS';
    enabled: boolean;
    maxMessagesPerDay: number;
    allowedStart: number;
    allowedEnd: number;
    allowedWeekdays: number[];
    killSwitchAt: Date | null;
  };
}) {
  const router = useRouter();
  const [saveState, saveAction, savePending] = useActionState<AutonomyFormState, FormData>(
    saveAutonomyAction,
    {},
  );
  const [killState, killAction, killPending] = useActionState<AutonomyFormState, FormData>(
    killSwitchAction,
    {},
  );

  useEffect(() => {
    if (saveState.ok || killState.ok) router.refresh();
  }, [saveState.ok, killState.ok, router]);

  return (
    <div className="space-y-4">
      {initial.killSwitchAt ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
          <span className="flex items-center gap-1.5 font-medium text-destructive">
            <AlertTriangle className="size-4" aria-hidden="true" />
            Todas as automações estão INTERROMPIDAS desde{' '}
            {new Date(initial.killSwitchAt).toLocaleString('pt-BR')}.
          </span>
          <p className="mt-1 text-xs text-muted-foreground">
            Para religar, marque “Autonomia habilitada” e salve — ou ajuste o nível antes.
          </p>
        </div>
      ) : null}

      <form action={saveAction} className="space-y-4">
        <fieldset>
          <legend className="text-sm font-semibold">Nível de autonomia</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {LEVELS.map((levelOption) => (
              <label
                key={levelOption.value}
                className={`cursor-pointer rounded-xl border p-3 text-sm transition-colors ${
                  initial.level === levelOption.value
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                    : 'border-border/60 bg-card/60 hover:bg-sidebar-accent/40'
                }`}
              >
                <input
                  type="radio"
                  name="level"
                  value={levelOption.value}
                  defaultChecked={initial.level === levelOption.value}
                  className="sr-only"
                />
                <span className="block font-semibold">{levelOption.title}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {levelOption.description}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="enabled" defaultChecked={initial.enabled} />
          Autonomia habilitada
          <span className="text-xs text-muted-foreground">
            (desmarcada = a IA continua propondo, mas nada executa sem você)
          </span>
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            <span className="block font-medium">Teto diário de mensagens automáticas</span>
            <input
              type="number"
              name="maxMessagesPerDay"
              defaultValue={initial.maxMessagesPerDay}
              min={0}
              max={200}
              className="mt-1 h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            <span className="mt-1 block text-xs text-muted-foreground">
              Máximo de acompanhamentos + campanhas automáticas por dia (0 = desliga a execução
              automática).
            </span>
          </label>
          <fieldset>
            <legend className="text-sm font-medium">Horários permitidos (Brasília)</legend>
            <div className="mt-1 flex items-center gap-2">
              <input
                type="number"
                name="allowedStart"
                defaultValue={initial.allowedStart}
                min={0}
                max={23}
                aria-label="Hora inicial"
                className="h-10 w-20 rounded-lg border border-input bg-input/40 px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              />
              <span className="text-muted-foreground">às</span>
              <input
                type="number"
                name="allowedEnd"
                defaultValue={initial.allowedEnd}
                min={0}
                max={23}
                aria-label="Hora final"
                className="h-10 w-20 rounded-lg border border-input bg-input/40 px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {WEEKDAYS.map((day) => (
                <label
                  key={day.value}
                  className="flex cursor-pointer items-center gap-1 rounded-lg border border-border/60 bg-card/60 px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    name="allowedWeekdays"
                    value={day.value}
                    defaultChecked={initial.allowedWeekdays.includes(day.value)}
                  />
                  {day.label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={savePending}>
            {savePending ? 'Salvando…' : 'Salvar configuração'}
          </Button>
          <FormMessage message={saveState.message} ok={saveState.ok} />
          {saveState.errors?.maxMessagesPerDay ? (
            <p className="w-full text-xs font-medium text-destructive">
              {saveState.errors.maxMessagesPerDay.join(' ')}
            </p>
          ) : null}
        </div>
      </form>

      <form action={killAction} className="space-y-2 rounded-xl border border-destructive/40 p-4">
        <p className="text-sm font-semibold text-destructive">Interromper todas as automações</p>
        <p className="text-xs text-muted-foreground">
          Efeito imediato: propostas continuam sendo geradas, mas NADA é aprovado ou enviado
          automaticamente. Mensagens já agendadas por você seguem as regras normais (cancele-as se
          quiser).
        </p>
        <input
          type="text"
          name="reason"
          placeholder="Motivo (opcional)"
          maxLength={200}
          className="h-10 w-full max-w-sm rounded-lg border border-input bg-input/40 px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <Button type="submit" variant="outline" disabled={killPending}>
          <AlertTriangle data-icon="inline-start" aria-hidden="true" />
          {killPending ? 'Interrompendo…' : 'Interromper tudo agora'}
        </Button>
        <FormMessage message={killState.message} ok={killState.ok} />
      </form>
    </div>
  );
}
