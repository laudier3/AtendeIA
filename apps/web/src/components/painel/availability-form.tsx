'use client';

import { useActionState, useState, type FormEvent } from 'react';
import { CirclePlus, Loader2, Trash2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import {
  saveAvailabilityAction,
  saveProfessionalWindowsAction,
  type AvailabilityState,
} from '@/app/actions/agenda';
import { Banner } from '@/components/auth/fields';

/** Rótulos dos dias — duplicados aqui de propósito: scheduling-core
 * importa o banco (prisma) e não pode entrar no bundle do client. */
const DAY_LABELS = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado',
] as const;

/** Opções de início (00:00–23:30) e fim (00:30–24:00) alinhadas a 30 min. */
const START_OPTIONS: { value: number; label: string }[] = [];
for (let minutes = 0; minutes <= 1410; minutes += 30) {
  START_OPTIONS.push({
    value: minutes,
    label: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
  });
}
const END_OPTIONS: { value: number; label: string }[] = [];
for (let minutes = 30; minutes <= 1440; minutes += 30) {
  END_OPTIONS.push({
    value: minutes,
    label: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
  });
}

type WindowRow = { startMinutes: number; endMinutes: number };

function groupByDay(
  windows: readonly { dayOfWeek: number; startMinutes: number; endMinutes: number }[],
): WindowRow[][] {
  const byDay: WindowRow[][] = Array.from({ length: 7 }, () => []);
  for (const window of windows) {
    if (window.dayOfWeek < 0 || window.dayOfWeek > 6) continue;
    byDay[window.dayOfWeek]?.push({
      startMinutes: window.startMinutes,
      endMinutes: window.endMinutes,
    });
  }
  for (const rows of byDay) rows.sort((a, b) => a.startMinutes - b.startMinutes);
  return byDay;
}

const SELECT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

const MAX_WINDOWS = 70;

/**
 * Grade semanal de horários disponíveis (7 dias × janelas início/fim em
 * slots de 30 min). Cada linha sempre carrega valores completos (selects);
 * a serialização só acontece no submit e a action revalida tudo com Zod.
 * A IA usa esta grade para oferecer horários no WhatsApp. Com
 * `professionalId`, edita a grade PRÓPRIA de um profissional (a ação
 * salva escopada por ele — a grade geral do tenant não é tocada).
 */
export function AvailabilityForm({
  initial,
  professionalId,
}: {
  initial: readonly { dayOfWeek: number; startMinutes: number; endMinutes: number }[];
  professionalId?: string;
}) {
  const saveAction = professionalId ? saveProfessionalWindowsAction : saveAvailabilityAction;
  const [state, action, isPending] = useActionState<AvailabilityState, FormData>(saveAction, {});
  const [windowsByDay, setWindowsByDay] = useState<WindowRow[][]>(() => groupByDay(initial));
  const [clientError, setClientError] = useState<string | null>(null);

  const totalWindows = windowsByDay.reduce((sum, rows) => sum + rows.length, 0);

  // Janela nova nasce no horário comercial (08:00–18:00) — nunca
  // 00:00–00:30; o dono ajusta o horário real no select.
  const addWindow = (dayOfWeek: number) => {
    setWindowsByDay((days) =>
      days.map((rows, index) =>
        index === dayOfWeek ? [...rows, { startMinutes: 480, endMinutes: 1080 }] : rows,
      ),
    );
  };

  const removeWindow = (dayOfWeek: number, rowIndex: number) => {
    setWindowsByDay((days) =>
      days.map((rows, index) =>
        index === dayOfWeek ? rows.filter((_, i) => i !== rowIndex) : rows,
      ),
    );
  };

  const updateWindow = (dayOfWeek: number, rowIndex: number, patch: Partial<WindowRow>) => {
    setWindowsByDay((days) =>
      days.map((rows, index) =>
        index === dayOfWeek
          ? rows.map((row, i) => (i === rowIndex ? { ...row, ...patch } : row))
          : rows,
      ),
    );
  };

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const invalidRange = windowsByDay.some((rows) =>
      rows.some((row) => row.startMinutes >= row.endMinutes),
    );
    if (totalWindows > MAX_WINDOWS) {
      event.preventDefault();
      setClientError(`Muitas janelas — no máximo ${MAX_WINDOWS} no total.`);
      return;
    }
    if (invalidRange) {
      event.preventDefault();
      setClientError('Revise os horários: o fim precisa ser depois do início em todas as janelas.');
      return;
    }
    setClientError(null);
  }

  const windowsJson = JSON.stringify(
    windowsByDay.flatMap((rows, dayOfWeek) =>
      rows.map((row) => ({
        dayOfWeek,
        startMinutes: row.startMinutes,
        endMinutes: row.endMinutes,
      })),
    ),
  );

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className="space-y-5">
      {professionalId ? <input type="hidden" name="professionalId" value={professionalId} /> : null}
      <input type="hidden" name="windowsJson" value={windowsJson} />

      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}
      {state.errors?.windowsJson?.[0] ? (
        <Banner tone="destructive">{state.errors.windowsJson[0]}</Banner>
      ) : null}
      {clientError ? <Banner tone="destructive">{clientError}</Banner> : null}

      <div className="grid gap-3 lg:grid-cols-2">
        {DAY_LABELS.map((label, dayOfWeek) => {
          const rows = windowsByDay[dayOfWeek] ?? [];
          return (
            <div key={label} className="rounded-xl border border-border/60 bg-background/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium text-foreground">{label}</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Adicionar janela em ${label}`}
                  onClick={() => addWindow(dayOfWeek)}
                >
                  <CirclePlus className="size-4" aria-hidden="true" />
                  Janela
                </Button>
              </div>

              {rows.length === 0 ? (
                <p className="py-3 text-center text-xs text-muted-foreground">Sem atendimento</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {rows.map((row, rowIndex) => (
                    <li key={rowIndex} className="flex items-center gap-2">
                      <select
                        aria-label={`Início da janela ${rowIndex + 1} em ${label}`}
                        value={row.startMinutes}
                        onChange={(event) =>
                          updateWindow(dayOfWeek, rowIndex, {
                            startMinutes: Number(event.target.value),
                          })
                        }
                        className={SELECT_CLASS}
                      >
                        {START_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <span className="text-xs text-muted-foreground">às</span>
                      <select
                        aria-label={`Fim da janela ${rowIndex + 1} em ${label}`}
                        value={row.endMinutes}
                        onChange={(event) =>
                          updateWindow(dayOfWeek, rowIndex, {
                            endMinutes: Number(event.target.value),
                          })
                        }
                        className={SELECT_CLASS}
                      >
                        {END_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        aria-label={`Remover janela ${rowIndex + 1} de ${label}`}
                        onClick={() => removeWindow(dayOfWeek, rowIndex)}
                      >
                        <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground">
        Os horários são oferecidos em blocos de 30 minutos, no fuso de Brasília. A IA nunca marca
        fora destas janelas.
      </p>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : professionalId ? (
            'Salvar grade do profissional'
          ) : (
            'Salvar grade de horários'
          )}
        </Button>
      </div>
    </form>
  );
}
