'use client';

// ─── Seção de pré-prontuário no painel de detalhe do agendamento ────
// Somente leitura para quem não gerencia (ex.: área do profissional);
// Dono/Admin/Gerente editam os dados e revisam. O CPF é SEMPRE mascarado
// na tela (o banco guarda só os dígitos) e as mutações passam pelas
// server actions (revalidação + auditoria no servidor).

import { useActionState, useState } from 'react';
import { ClipboardCheck, UserRound } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { maskCpf } from '@smartatende/validation';
import type { PreChartView } from '@/lib/agenda/prechart-core';
import { PRECHART_MISSING_LABELS } from '@/lib/agenda/prechart-shared';
import {
  reviewPreChartAction,
  savePreChartAction,
  type PreChartActionState,
} from '@/app/actions/prechart';

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-input bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/50 focus:ring-2 focus:ring-primary/20';

const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';

const STATUS_LABELS: Record<PreChartView['status'], string> = {
  DRAFT: 'Aguardando dados',
  PENDING_REVIEW: 'Aguardando revisão',
  REVIEWED: 'Revisado',
};

const INITIAL_STATE: PreChartActionState = { ok: false, message: null };

// O detalhe chega por fetch/JSON: Date vira string ISO no client — coage
// os dois formatos (o servidor envia Date real, o client recebe string).
function formatBirthDate(date: Date | string | null): string {
  if (!date) return '—';
  const value = typeof date === 'string' ? new Date(date) : date;
  if (Number.isNaN(value.getTime())) return '—';
  const [year, month, day] = value.toISOString().slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

function toDateInputValue(date: Date | string | null): string {
  if (!date) return '';
  const value = typeof date === 'string' ? new Date(date) : date;
  return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
}

/**
 * Pré-prontuário de um agendamento. `onChanged` avisa o painel para
 * refazer o fetch do detalhe depois de salvar/revisar.
 */
export function PreChartSection({
  appointmentId,
  preChart,
  canEdit,
  onChanged,
}: {
  appointmentId: string;
  preChart: PreChartView | null;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [saveState, saveAction, savePending] = useActionState(savePreChartAction, INITIAL_STATE);
  const [reviewState, reviewAction, reviewPending] = useActionState(
    reviewPreChartAction,
    INITIAL_STATE,
  );
  const [editing, setEditing] = useState(false);
  const [lastHandled, setLastHandled] = useState<PreChartActionState | null>(null);

  // Callbacks do useActionState só disparam com estado NOVO (senão o
  // onChanged re-executaria a cada render do painel).
  if (saveState !== lastHandled && saveState.message) {
    setLastHandled(saveState);
    if (saveState.ok) {
      setEditing(false);
      onChanged();
    }
  }

  if (!preChart) {
    return (
      <div className="rounded-xl border border-border/60 bg-background/40 p-3">
        <p className="flex items-center gap-2 text-sm font-medium">
          <ClipboardCheck className="size-4 text-muted-foreground" aria-hidden="true" />
          Pré-prontuário
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          Sem pré-prontuário — ele é criado automaticamente quando a IA marca um horário com o
          cliente.
        </p>
      </div>
    );
  }

  const reviewedInfo =
    preChart.reviewedAt && preChart.reviewedBy
      ? `por ${preChart.reviewedBy.name} em ${new Date(preChart.reviewedAt).toLocaleString(
          'pt-BR',
          {
            timeZone: 'America/Sao_Paulo',
          },
        )}`
      : null;

  return (
    <div className="space-y-3 rounded-xl border border-border/60 bg-background/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-medium">
          <ClipboardCheck className="size-4 text-muted-foreground" aria-hidden="true" />
          Pré-prontuário
        </p>
        <span
          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${
            preChart.status === 'REVIEWED'
              ? 'bg-emerald-500/10 text-emerald-700 ring-emerald-500/30'
              : preChart.status === 'PENDING_REVIEW'
                ? 'bg-amber-500/10 text-amber-700 ring-amber-500/30'
                : 'bg-sky-500/10 text-sky-700 ring-sky-500/30'
          }`}
        >
          {STATUS_LABELS[preChart.status]}
        </span>
      </div>

      {preChart.missingFields.length > 0 ? (
        <ul className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-800">
          {preChart.missingFields.map((key) => (
            <li key={key}>• {PRECHART_MISSING_LABELS[key]}</li>
          ))}
        </ul>
      ) : null}

      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium text-muted-foreground">Cliente</dt>
          <dd className="mt-0.5 flex items-center gap-1.5 break-words">
            <UserRound className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {preChart.clientName}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted-foreground">Telefone</dt>
          <dd className="mt-0.5 break-words">{preChart.contact?.phone ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted-foreground">E-mail</dt>
          <dd className="mt-0.5 break-words">{preChart.contact?.email ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted-foreground">Nascimento</dt>
          <dd className="mt-0.5 break-words">
            {formatBirthDate(preChart.contact?.birthDate ?? null)}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted-foreground">CPF</dt>
          <dd className="mt-0.5 break-words tabular-nums">
            {preChart.contact?.document ? maskCpf(preChart.contact.document) : '—'}
          </dd>
        </div>
        {preChart.service?.requiresDocument && !preChart.contact?.document ? (
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Documento</dt>
            <dd className="mt-0.5 text-xs text-amber-700">O serviço exige CPF — pendente.</dd>
          </div>
        ) : null}
      </dl>

      {preChart.reason ? (
        <div>
          <p className="text-xs font-medium text-muted-foreground">Motivo</p>
          <p className="mt-1 whitespace-pre-wrap text-sm">{preChart.reason}</p>
        </div>
      ) : null}
      {preChart.clientObservations ? (
        <div>
          <p className="text-xs font-medium text-muted-foreground">Observações do cliente</p>
          <p className="mt-1 whitespace-pre-wrap text-sm">{preChart.clientObservations}</p>
        </div>
      ) : null}

      {reviewedInfo ? (
        <p className="text-xs text-muted-foreground">Revisado {reviewedInfo}.</p>
      ) : null}

      {editing ? (
        <form action={saveAction} className="space-y-3 rounded-lg border border-border/60 p-3">
          <input type="hidden" name="appointmentId" value={appointmentId} />
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Nome completo *
              </span>
              <input
                name="name"
                required
                defaultValue={preChart.contact?.name ?? preChart.clientName}
                className={`${INPUT_CLASS} w-full`}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                CPF {preChart.service?.requiresDocument ? '*' : '(opcional)'}
              </span>
              <input
                name="document"
                inputMode="numeric"
                placeholder="000.000.000-00"
                defaultValue={preChart.contact?.document ?? ''}
                className={`${INPUT_CLASS} w-full`}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Nascimento
              </span>
              <input
                type="date"
                name="birthDate"
                defaultValue={toDateInputValue(preChart.contact?.birthDate ?? null)}
                className={`${INPUT_CLASS} w-full`}
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Motivo</span>
            <textarea
              name="reason"
              rows={2}
              defaultValue={preChart.reason ?? ''}
              className={TEXTAREA_CLASS}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Observações do cliente
            </span>
            <textarea
              name="clientObservations"
              rows={2}
              defaultValue={preChart.clientObservations ?? ''}
              className={TEXTAREA_CLASS}
            />
          </label>
          {saveState.message ? (
            <p
              className={`rounded-lg px-3 py-2 text-sm ${
                saveState.ok
                  ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-700'
                  : 'border border-destructive/30 bg-destructive/10 text-destructive'
              }`}
            >
              {saveState.message}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={savePending}>
              {savePending ? 'Salvando…' : 'Salvar'}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      ) : canEdit ? (
        <form action={reviewAction} className="flex flex-wrap gap-2">
          <input type="hidden" name="appointmentId" value={appointmentId} />
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
            Editar dados
          </Button>
          {preChart.status !== 'REVIEWED' ? (
            <Button type="submit" size="sm" disabled={reviewPending}>
              {reviewPending ? 'Revisando…' : 'Marcar como revisado'}
            </Button>
          ) : null}
          {reviewState.message ? (
            <span
              className={`self-center text-sm ${
                reviewState.ok ? 'text-emerald-700' : 'text-destructive'
              }`}
            >
              {reviewState.message}
            </span>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
