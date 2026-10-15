'use client';

import { useActionState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import {
  deleteProfessionalBlockAction,
  saveProfessionalBlockAction,
  type ProfessionalActionState,
} from '@/app/actions/agenda';
import { Banner } from '@/components/auth/fields';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

/** Opções de horário alinhadas a 30 min (00:00–24:00), usadas no início e
 * no fim da pausa. */
const TIME_OPTIONS: { value: number; label: string }[] = [];
for (let minutes = 0; minutes <= 1440; minutes += 30) {
  TIME_OPTIONS.push({
    value: minutes,
    label: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
  });
}

function formatRange(startMinutes: number | null, endMinutes: number | null): string {
  if (startMinutes === null || endMinutes === null) return 'Dia inteiro';
  return `${TIME_OPTIONS.find((option) => option.value === startMinutes)?.label ?? startMinutes}–${
    TIME_OPTIONS.find((option) => option.value === endMinutes)?.label ?? endMinutes
  }`;
}

export type BlockView = {
  id: string;
  date: string;
  startMinutes: number | null;
  endMinutes: number | null;
  reason: string | null;
};

/**
 * Bloqueios (pausas/férias) de um profissional. Faixa em branco = dia
 * inteiro. O backend recusa bloqueio que invalidaria agendamento já
 * marcado — a mensagem aparece no banner.
 */
export function ProfessionalBlocks({
  professionalId,
  blocks,
}: {
  professionalId: string;
  blocks: readonly BlockView[];
}) {
  const [saveState, saveAction, isSaving] = useActionState<ProfessionalActionState, FormData>(
    saveProfessionalBlockAction,
    {},
  );
  const [deleteState, deleteAction, isDeleting] = useActionState<ProfessionalActionState, FormData>(
    deleteProfessionalBlockAction,
    {},
  );

  return (
    <div className="space-y-4">
      <form action={saveAction} noValidate className="space-y-3">
        <input type="hidden" name="professionalId" value={professionalId} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Data</span>
            <input type="date" name="date" required className={`${INPUT_CLASS} w-full`} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Início (vazio = dia inteiro)
            </span>
            <select name="startMinutes" className={`${INPUT_CLASS} w-full`} defaultValue="">
              <option value="">—</option>
              {TIME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Fim</span>
            <select name="endMinutes" className={`${INPUT_CLASS} w-full`} defaultValue="">
              <option value="">—</option>
              {TIME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Motivo (opcional)
            </span>
            <input
              type="text"
              name="reason"
              placeholder="Ex.: férias, congresso"
              maxLength={200}
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
        </div>
        {saveState.message ? (
          <Banner tone={saveState.ok ? 'success' : 'destructive'}>{saveState.message}</Banner>
        ) : null}
        <Button type="submit" variant="outline" disabled={isSaving}>
          {isSaving ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : (
            'Adicionar bloqueio'
          )}
        </Button>
      </form>

      {deleteState.message ? (
        <Banner tone={deleteState.ok ? 'success' : 'destructive'}>{deleteState.message}</Banner>
      ) : null}

      {blocks.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Sem bloqueios. Férias ou pausas impedem a IA de oferecer esses horários — agendamentos já
          marcados nunca são invalidados.
        </p>
      ) : (
        <ul className="space-y-2">
          {blocks.map((block) => (
            <li
              key={block.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 px-4 py-2.5"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {new Date(`${block.date}T12:00:00`).toLocaleDateString('pt-BR')} —{' '}
                  {formatRange(block.startMinutes, block.endMinutes)}
                </p>
                {block.reason ? (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{block.reason}</p>
                ) : null}
              </div>
              <form action={deleteAction}>
                <input type="hidden" name="professionalId" value={professionalId} />
                <input type="hidden" name="blockId" value={block.id} />
                <Button
                  type="submit"
                  size="icon"
                  variant="outline"
                  aria-label={`Remover bloqueio de ${block.date}`}
                  disabled={isDeleting}
                >
                  <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
