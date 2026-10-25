'use client';

import { useEffect, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Loader2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import type { AppointmentDetailView } from '@/lib/agenda/appointments';
import { formatBrazilDate, minutesToTimeLabel } from '@/lib/agenda/date-time';
import { PreChartSection } from '@/components/painel/agenda/prechart-section';
import { ProfessionalAvatar } from '@/components/painel/agenda/professional-avatar';
import { ORIGIN_LABELS, STATUS_LABELS, StatusBadge } from '@/components/painel/agenda/status';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

const HISTORY_KIND_LABELS: Record<string, string> = {
  CREATED: 'Criado',
  CANCELLED: 'Cancelado',
  RESCHEDULED: 'Remarcado',
  STATUS_CHANGED: 'Status alterado',
};

/** Resposta do endpoint de horários livres. */
type Slot = { time: string; professionals: { id: string; name: string }[] };

/**
 * Painel de detalhe de UM agendamento (calendário e tabela): dados, quem
 * mudou o quê (histórico), e — para Dono/Admin/Gerente — transição de
 * status, remarcação (só horários válidos, revalidados no backend) e
 * cancelamento. Toda mutação é revalidada no servidor; o client apenas
 * reflete o resultado.
 */
export function AppointmentDetailPanel({
  appointmentId,
  canEdit,
  onClose,
  onChanged,
}: {
  appointmentId: string | null;
  canEdit: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  // Resultado do ÚLTIMO fetch do detalhe. Carregando/erro/dados são
  // DERIVADOS comparando o id do resultado com o id selecionado — o
  // efeito só chama setState dentro do callback assíncrono do fetch.
  const [detailResult, setDetailResult] = useState<
    { id: string; detail: AppointmentDetailView } | { id: string; error: true } | null
  >(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Remarcação: data/horário novos (horários vêm da MESMA grade/regras
  // da IA via /api/painel/agenda/slots). O toggle guarda o ID do
  // agendamento a que pertence — trocar de agendamento zera no render.
  const [rescheduling, setRescheduling] = useState<string | null>(null);
  const isRescheduling = rescheduling === appointmentId;
  const [newDate, setNewDate] = useState('');
  const [newTime, setNewTime] = useState('');
  const [slotsResult, setSlotsResult] = useState<{ key: string; slots: Slot[] } | null>(null);

  // Cancelamento em dois passos (evita clique acidental).
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  const isConfirmCancel = confirmCancel === appointmentId;

  useEffect(() => {
    if (!appointmentId) return;
    let alive = true;
    const controller = new AbortController();
    fetch(`/api/painel/agenda/appointments/${appointmentId}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`detail: ${response.status}`);
        const json = (await response.json()) as AppointmentDetailView;
        if (!alive) return;
        setDetailResult({ id: appointmentId, detail: json });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setDetailResult({ id: appointmentId, error: true });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [appointmentId, refreshKey]);

  // Derivado no render (nenhum setState síncrono em efeito).
  const detail =
    detailResult !== null && detailResult.id === appointmentId && 'detail' in detailResult
      ? detailResult.detail
      : null;
  const loadError =
    detailResult !== null && detailResult.id === appointmentId && 'error' in detailResult;

  // Horários livres para a remarcação — mesma regra do agendamento.
  const slotsKey =
    isRescheduling && newDate && detail ? `${newDate}|${detail.professional?.id ?? ''}` : null;
  const slotsLoading = slotsKey !== null && slotsResult?.key !== slotsKey;
  const slots = slotsKey !== null && slotsResult?.key === slotsKey ? slotsResult.slots : null;

  useEffect(() => {
    if (!slotsKey || !detail) return;
    const params = new URLSearchParams({ date: newDate });
    if (detail.professional) params.set('professionalId', detail.professional.id);
    let alive = true;
    const controller = new AbortController();
    fetch(`/api/painel/agenda/slots?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`slots: ${response.status}`);
        const json = (await response.json()) as { slots: Slot[] };
        if (!alive) return;
        setSlotsResult({ key: slotsKey, slots: json.slots });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setSlotsResult({ key: slotsKey, slots: [] });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [slotsKey, newDate, detail]);

  const patch = async (body: unknown): Promise<boolean> => {
    if (!appointmentId) return false;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/painel/agenda/appointments/${appointmentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        setMessage(json.error ?? 'Não foi possível alterar o agendamento.');
        return false;
      }
      onChanged();
      return true;
    } catch {
      setMessage('Não foi possível alterar o agendamento.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const changeStatus = async (status: string) => {
    const ok = await patch({ action: 'status', status });
    if (ok) {
      setMessage(null);
      setRefreshKey((key) => key + 1);
    }
  };

  const reschedule = async () => {
    const ok = await patch({ action: 'reschedule', newDate, newTime });
    if (ok) {
      setRescheduling(null);
      setNewDate('');
      setNewTime('');
      setSlotsResult(null);
      setRefreshKey((key) => key + 1);
    }
  };

  const cancel = async () => {
    if (!appointmentId) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/painel/agenda/appointments/${appointmentId}`, {
        method: 'DELETE',
      });
      const json = (await response.json()) as { error?: string };
      if (!response.ok) {
        setMessage(json.error ?? 'Não foi possível cancelar.');
        return;
      }
      onChanged();
      setMessage(null);
      setRefreshKey((key) => key + 1);
    } catch {
      setMessage('Não foi possível cancelar.');
    } finally {
      setBusy(false);
    }
  };

  const open = appointmentId !== null;

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(92vw,34rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-6 shadow-2xl outline-none">
          {loadError ? (
            <p className="py-6 text-center text-sm text-destructive">
              Não foi possível carregar o agendamento.
            </p>
          ) : !detail ? (
            <p className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Carregando…
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <Dialog.Title className="text-lg font-bold tracking-tight">
                    {detail.contact?.name ?? detail.clientName ?? 'Cliente'}
                  </Dialog.Title>
                  <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                    {formatBrazilDate(detail.date)} às {minutesToTimeLabel(detail.startMinutes)} ·{' '}
                    {detail.durationMinutes} min
                  </Dialog.Description>
                </div>
                <StatusBadge status={detail.status} />
              </div>

              <dl className="grid gap-2 rounded-xl border border-border/60 bg-background/40 p-3 text-sm sm:grid-cols-2">
                <DetailField label="Serviço" value={detail.service?.name ?? '—'} />
                {detail.professional ? (
                  <div>
                    <dt className="text-xs font-medium text-muted-foreground">Profissional</dt>
                    <dd className="mt-0.5 flex items-center gap-2 break-words">
                      <ProfessionalAvatar
                        avatarUrl={detail.professional.avatarUrl}
                        name={detail.professional.name}
                        className="size-6 shrink-0 rounded-md text-[9px]"
                      />
                      {detail.professional.name}
                    </dd>
                  </div>
                ) : (
                  <DetailField label="Profissional" value="Sem profissional" />
                )}
                <DetailField
                  label="Telefone"
                  value={detail.contact?.phone ?? detail.clientPhone ?? '—'}
                />
                <DetailField label="Origem" value={ORIGIN_LABELS[detail.origin] ?? detail.origin} />
                <DetailField
                  label="Criado por"
                  value={
                    detail.createdBy?.name ??
                    (detail.origin === 'AI'
                      ? 'IA'
                      : (ORIGIN_LABELS[detail.origin] ?? detail.origin))
                  }
                />
                <DetailField
                  label="Criado em"
                  value={new Date(detail.createdAt).toLocaleString('pt-BR', {
                    timeZone: 'America/Sao_Paulo',
                  })}
                />
                {detail.canceledAt ? (
                  <DetailField
                    label="Cancelado em"
                    value={new Date(detail.canceledAt).toLocaleString('pt-BR', {
                      timeZone: 'America/Sao_Paulo',
                    })}
                  />
                ) : null}
                {detail.canceledBy ? (
                  <DetailField label="Cancelado por" value={detail.canceledBy.name} />
                ) : null}
              </dl>

              {detail.internalNotes ? (
                <div>
                  <p className="text-xs font-medium text-muted-foreground">Observações internas</p>
                  <p className="mt-1 whitespace-pre-wrap rounded-xl border border-border/60 bg-background/40 p-3 text-sm">
                    {detail.internalNotes}
                  </p>
                </div>
              ) : null}

              {/* Ações — apenas quem pode gerenciar; cancelado é terminal. */}
              {canEdit && detail.status !== 'CANCELLED' ? (
                <div className="space-y-3 rounded-xl border border-border/60 p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    Mudar status
                    <select
                      value={detail.status}
                      disabled={busy}
                      onChange={(event) => changeStatus(event.target.value)}
                      className={`${INPUT_CLASS} min-w-44 flex-1`}
                    >
                      {(
                        ['PENDING', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'NO_SHOW'] as const
                      ).map((status) => (
                        <option key={status} value={status}>
                          {STATUS_LABELS[status]}
                        </option>
                      ))}
                    </select>
                  </label>

                  {isRescheduling ? (
                    <div className="space-y-3 rounded-lg border border-border/60 p-3">
                      <p className="text-sm font-medium">Remarcar para</p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <label className="block">
                          <span className="mb-1 block text-xs font-medium text-muted-foreground">
                            Nova data
                          </span>
                          <input
                            type="date"
                            value={newDate}
                            onChange={(event) => {
                              setNewDate(event.target.value);
                              setNewTime('');
                            }}
                            className={`${INPUT_CLASS} w-full`}
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-xs font-medium text-muted-foreground">
                            Novo horário
                          </span>
                          <select
                            value={newTime}
                            disabled={!newDate || slotsLoading}
                            onChange={(event) => setNewTime(event.target.value)}
                            className={`${INPUT_CLASS} w-full disabled:opacity-60`}
                          >
                            <option value="">
                              {slotsLoading
                                ? 'Carregando horários…'
                                : !newDate
                                  ? 'Escolha a data'
                                  : (slots ?? []).length === 0
                                    ? 'Nenhum horário livre'
                                    : 'Selecione o horário'}
                            </option>
                            {(slots ?? []).map((slot) => (
                              <option key={slot.time} value={slot.time}>
                                {slot.time}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy || !newTime}
                          onClick={reschedule}
                        >
                          {busy ? 'Remarcando…' : 'Confirmar remarcação'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setRescheduling(null)}
                        >
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setRescheduling(appointmentId)}
                      >
                        Remarcar
                      </Button>
                      {isConfirmCancel ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busy}
                            onClick={cancel}
                          >
                            {busy ? 'Cancelando…' : 'Confirmar cancelamento'}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmCancel(null)}
                          >
                            Voltar
                          </Button>
                        </>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="text-destructive"
                          onClick={() => setConfirmCancel(appointmentId)}
                        >
                          Cancelar agendamento
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ) : null}

              {message ? (
                <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {message}
                </p>
              ) : null}

              {/* Pré-prontuário (spec out/2026): criado pelo backend quando
                  a IA marca um horário CONFIRMADO — status, dados pendentes,
                  motivo/observações e revisão humana (com auditoria). */}
              <PreChartSection
                appointmentId={detail.id}
                preChart={detail.preChart}
                canEdit={canEdit}
                onChanged={() => setRefreshKey((key) => key + 1)}
              />

              {/* Histórico: quem mudou o quê, com origem (IA/painel). */}
              <div>
                <p className="text-xs font-medium text-muted-foreground">Histórico de mudanças</p>
                <ul className="mt-2 space-y-1.5">
                  {detail.history.length === 0 ? (
                    <li className="text-sm text-muted-foreground">Sem mudanças registradas.</li>
                  ) : (
                    detail.history.map((entry) => (
                      <li
                        key={entry.id}
                        className="rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-sm"
                      >
                        <span className="font-medium">
                          {HISTORY_KIND_LABELS[entry.kind] ?? entry.kind}
                        </span>
                        {entry.fromValue && entry.toValue ? (
                          <span className="text-muted-foreground">
                            {' '}
                            {entry.kind === 'RESCHEDULED'
                              ? 'para nova data/hora'
                              : `${entry.fromValue} → ${entry.toValue}`}
                          </span>
                        ) : null}
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {new Date(entry.createdAt).toLocaleString('pt-BR', {
                            timeZone: 'America/Sao_Paulo',
                          })}
                          {entry.actorSource || entry.actorUserName
                            ? ` · ${entry.actorUserName ?? ''}${
                                entry.actorSource
                                  ? ` (${ORIGIN_LABELS[entry.actorSource] ?? entry.actorSource})`
                                  : ''
                              }`
                            : ''}
                        </span>
                      </li>
                    ))
                  )}
                </ul>
              </div>

              <div className="flex justify-end">
                <Dialog.Close render={<Button variant="outline">Fechar</Button>} />
              </div>
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words">{value}</dd>
    </div>
  );
}
