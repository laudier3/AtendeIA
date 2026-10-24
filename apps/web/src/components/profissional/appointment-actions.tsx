'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useActionState } from 'react';
import { Loader2, NotebookPen, Play, CheckCircle2, BellRing } from 'lucide-react';

import { Badge, Button, cn } from '@smartatende/ui';
import {
  professionalRequestAction,
  professionalSaveNoteAction,
  professionalUpdateAppointmentStatusAction,
  type ProfessionalActionState,
} from '@/app/actions/professional-access';
import { Banner } from '@/components/auth/fields';
import { STATUS_LABELS_INTERNAL } from './status-labels';

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

/**
 * Ações do profissional sobre UM atendimento, cada uma gated pela flag da
 * linha ProfessionalAccess (canUpdateStatus/canAddNotes/canRequestChanges)
 * revalidada na ACTION — o client só decide o que renderizar.
 */
export function AppointmentActions({
  appointmentId,
  status,
  internalNotes,
  canUpdateStatus,
  canAddNotes,
  canRequestChanges,
}: {
  appointmentId: string;
  status: string;
  internalNotes: string | null;
  canUpdateStatus: boolean;
  canAddNotes: boolean;
  canRequestChanges: boolean;
}) {
  const router = useRouter();

  return (
    <div className="space-y-4">
      {canUpdateStatus && status !== 'CANCELLED' && status !== 'NO_SHOW' ? (
        <StatusActions
          appointmentId={appointmentId}
          status={status}
          onDone={() => router.refresh()}
        />
      ) : null}
      {canAddNotes ? (
        <NoteAction
          appointmentId={appointmentId}
          internalNotes={internalNotes}
          onDone={() => router.refresh()}
        />
      ) : null}
      {canRequestChanges && status !== 'CANCELLED' ? (
        <RequestAction appointmentId={appointmentId} onDone={() => router.refresh()} />
      ) : null}

      {!canUpdateStatus && !canAddNotes && !canRequestChanges ? (
        <p className="text-xs text-muted-foreground">
          Seu acesso é de consulta: para alterar status, notas ou pedir mudanças, fale com a
          empresa.
        </p>
      ) : null}
    </div>
  );
}

function StatusActions({
  appointmentId,
  status,
  onDone,
}: {
  appointmentId: string;
  status: string;
  onDone: () => void;
}) {
  const [state, action, isPending] = useActionState<ProfessionalActionState, FormData>(
    professionalUpdateAppointmentStatusAction,
    {},
  );
  useRefreshOnSuccess(state, onDone);

  const next =
    status === 'PENDING' || status === 'CONFIRMED'
      ? { value: 'IN_PROGRESS', label: 'Marcar como iniciado', icon: Play }
      : status === 'IN_PROGRESS'
        ? { value: 'COMPLETED', label: 'Marcar como concluído', icon: CheckCircle2 }
        : null;

  if (!next) return null;
  const Icon = next.icon;
  return (
    <form action={action} className="contents">
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <input type="hidden" name="status" value={next.value} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
          ) : (
            <Icon className="size-4" data-icon="inline-start" aria-hidden="true" />
          )}
          {next.label}
        </Button>
        {state.message ? (
          <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
        ) : null}
      </div>
    </form>
  );
}

function NoteAction({
  appointmentId,
  internalNotes,
  onDone,
}: {
  appointmentId: string;
  internalNotes: string | null;
  onDone: () => void;
}) {
  const [state, action, isPending] = useActionState<ProfessionalActionState, FormData>(
    professionalSaveNoteAction,
    {},
  );
  const formRef = useRef<HTMLFormElement>(null);
  useRefreshOnSuccess(state, onDone);

  return (
    <form
      ref={formRef}
      action={action}
      className="space-y-2 rounded-xl border border-border/60 bg-background/40 p-3"
    >
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Nota autorizada (visível para a empresa)
        <textarea
          name="note"
          defaultValue={internalNotes ?? ''}
          rows={3}
          maxLength={1000}
          placeholder="Registre algo relevante do atendimento…"
          className={cn(INPUT_CLASS, 'h-auto resize-y py-2')}
        />
      </label>
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="outline" size="sm" disabled={isPending}>
          {isPending ? (
            <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
          ) : (
            <NotebookPen className="size-4" data-icon="inline-start" aria-hidden="true" />
          )}
          Salvar nota
        </Button>
        {state.message ? (
          <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
        ) : null}
      </div>
    </form>
  );
}

function RequestAction({ appointmentId, onDone }: { appointmentId: string; onDone: () => void }) {
  const [state, action, isPending] = useActionState<ProfessionalActionState, FormData>(
    professionalRequestAction,
    {},
  );
  useRefreshOnSuccess(state, onDone);

  return (
    <form
      action={action}
      className="space-y-2 rounded-xl border border-border/60 bg-background/40 p-3"
    >
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <BellRing className="size-3.5" aria-hidden="true" />
        Solicitar à empresa (não altera a agenda)
      </span>
      <div className="grid gap-2 sm:grid-cols-2">
        <select
          name="kind"
          className={INPUT_CLASS}
          defaultValue="NO_SHOW"
          aria-label="Tipo de solicitação"
        >
          <option value="NO_SHOW">Sinalizar não comparecimento</option>
          <option value="BLOCK">Pedir bloqueio de horário</option>
          <option value="CHANGE">Pedir alteração de agendamento</option>
        </select>
        <input
          name="note"
          maxLength={500}
          placeholder="Detalhe (opcional)"
          className={INPUT_CLASS}
        />
      </div>
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="outline" size="sm" disabled={isPending}>
          {isPending ? 'Enviando…' : 'Enviar solicitação'}
        </Button>
        {state.message ? (
          <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
        ) : null}
      </div>
    </form>
  );
}

/** Após sucesso da action, re-renderiza a página (dados voltam do servidor). */
function useRefreshOnSuccess(state: ProfessionalActionState, onDone: () => void) {
  useEffect(() => {
    if (state.ok) onDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.ok]);
}
