'use client';

import { useActionState, useState } from 'react';
import { Ban, CalendarX2, Loader2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import {
  deleteTenantBlockAction,
  saveTenantBlockAction,
  type ProfessionalActionState,
} from '@/app/actions/agenda';
import { Banner } from '@/components/auth/fields';
import { formatBrazilDate, minutesToTimeLabel } from '@/lib/agenda/date-time';
import type { TenantBlockView } from '@/lib/agenda/professionals';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

/** 'HH:MM' → minutos desde meia-noite (a action valida por minutos). */
function timeToMinutes(value: string): string {
  if (!/^\d{2}:\d{2}$/.test(value)) return '';
  const [hours, minutes] = value.split(':').map(Number);
  return String(hours! * 60 + minutes!);
}

/**
 * Bloqueios da EMPRESA (feriados/folgas — valem para TODOS os
 * profissionais e para a agenda geral). Data sempre obrigatória; sem
 * horários = dia inteiro. A lib recusa bloqueio que invalidaria um
 * agendamento já marcado (o painel mostra a mensagem honesta).
 */
export function TenantBlocks({
  blocks,
  canEdit,
}: {
  blocks: readonly TenantBlockView[];
  canEdit: boolean;
}) {
  const [createState, createAction, isPending] = useActionState<ProfessionalActionState, FormData>(
    saveTenantBlockAction,
    {},
  );
  const [deleteState, deleteAction] = useActionState<ProfessionalActionState, FormData>(
    deleteTenantBlockAction,
    {},
  );
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');

  return (
    <div className="space-y-4">
      {canEdit ? (
        <form
          key={createState.ok && createState.message ? `ok-${createState.message}` : 'form'}
          action={createAction}
          noValidate
          className="grid gap-3 rounded-xl border border-border/60 p-3 sm:grid-cols-[10rem_1fr_1fr_1fr_auto]"
        >
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Data</span>
            <input type="date" name="date" required className={`${INPUT_CLASS} w-full`} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Início (opcional)
            </span>
            <input
              type="time"
              value={startTime}
              onChange={(event) => setStartTime(event.target.value)}
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Fim (opcional)
            </span>
            <input
              type="time"
              value={endTime}
              onChange={(event) => setEndTime(event.target.value)}
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Motivo (opcional)
            </span>
            <input
              type="text"
              name="reason"
              maxLength={200}
              placeholder="Ex.: Feriado"
              className={`${INPUT_CLASS} w-full`}
            />
          </label>
          <div className="flex items-end">
            <Button type="submit" disabled={isPending} className="w-full">
              {isPending ? (
                <>
                  <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                  Salvando…
                </>
              ) : (
                <>
                  <Ban className="size-4" data-icon="inline-start" aria-hidden="true" />
                  Adicionar bloqueio
                </>
              )}
            </Button>
          </div>
          <input type="hidden" name="startMinutes" value={timeToMinutes(startTime)} />
          <input type="hidden" name="endMinutes" value={timeToMinutes(endTime)} />
          {createState.message ? (
            <div className="sm:col-span-5">
              <Banner tone={createState.ok ? 'success' : 'destructive'}>
                {createState.message}
              </Banner>
            </div>
          ) : null}
        </form>
      ) : null}

      {deleteState.message ? (
        <Banner tone={deleteState.ok ? 'success' : 'destructive'}>{deleteState.message}</Banner>
      ) : null}

      {blocks.length === 0 ? (
        <p className="flex items-center gap-2 rounded-xl border border-border/60 bg-background/40 px-4 py-6 text-sm text-muted-foreground">
          <CalendarX2 className="size-4 shrink-0" aria-hidden="true" />
          Nenhum bloqueio da empresa. Feriados e folgas entram aqui e valem para todos.
        </p>
      ) : (
        <ul className="space-y-2">
          {blocks.map((block) => (
            <li
              key={block.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/40 px-4 py-3"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {formatBrazilDate(block.date)}
                  {block.startMinutes !== null && block.endMinutes !== null
                    ? ` · ${minutesToTimeLabel(block.startMinutes)}–${minutesToTimeLabel(block.endMinutes)}`
                    : ' · dia inteiro'}
                </p>
                {block.reason ? (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{block.reason}</p>
                ) : null}
              </div>
              {canEdit ? (
                <form action={deleteAction}>
                  <input type="hidden" name="blockId" value={block.id} />
                  <Button
                    type="submit"
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    aria-label={`Remover bloqueio de ${formatBrazilDate(block.date)}`}
                  >
                    Remover
                  </Button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
