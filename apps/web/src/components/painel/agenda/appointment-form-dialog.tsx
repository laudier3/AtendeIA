'use client';

import { useEffect, useRef, useState } from 'react';
import { useActionState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { CalendarPlus, Loader2, RefreshCw, UserPlus } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { bookAppointmentAction, type BookAppointmentState } from '@/app/actions/agenda';
import { Banner } from '@/components/auth/fields';
import { ProfessionalAvatar } from '@/components/painel/agenda/professional-avatar';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

export type BookingServiceOption = { id: string; name: string };
export type BookingProfessionalOption = {
  id: string;
  name: string;
  avatarUrl: string | null;
  active: boolean;
};

/** Resposta do endpoint de horários livres (vínculo hora→funcionário). */
type Slot = { time: string; professionals: { id: string; name: string }[] };

type SlotsResult = { key: string; slots: Slot[]; reasons: string[]; error: boolean };

type ContactMatch = { id: string; name: string; phone: string | null };

/** Durações explícitas válidas (derivada do serviço/profissional quando
 * o usuário deixa em automático). */
const DURATION_OPTIONS = [30, 60, 90, 120, 180, 240] as const;

function slotsKey(
  date: string,
  serviceId: string,
  chosenProfessionalId: string | null,
  refreshKey: number,
): string {
  return [date, serviceId, chosenProfessionalId ?? '', refreshKey].join('|');
}

/**
 * Formulário de agendamento manual do painel — cliente existente (busca
 * no CRM do tenant) OU novo (nome + telefone), serviço, profissional,
 * data/hora (só horários VÁLIDOS — grade, bloqueios, ocupação e vínculo
 * de serviço, o mesmo cálculo da IA), duração, status e observações
 * internas. O backend revalida tudo de novo na hora de gravar (corrida
 * de slot incluída) — o client nunca é fonte de verdade.
 */
export function AppointmentFormDialog({
  open,
  onOpenChange,
  onChanged,
  services,
  professionals,
  initialDate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
  services: readonly BookingServiceOption[];
  professionals: readonly BookingProfessionalOption[];
  /** Data pré-selecionada (ex.: clique num dia do calendário). O pai
   * remonta com key própria para cada data. */
  initialDate?: string;
}) {
  const [state, action, isPending] = useActionState<BookAppointmentState, FormData>(
    bookAppointmentAction,
    {},
  );

  // Só profissionais ATIVOS podem receber agendamento (o backend revalida).
  const bookableProfessionals = professionals.filter((professional) => professional.active);

  const [date, setDate] = useState(initialDate ?? '');
  const [time, setTime] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [chosenProfessionalId, setChosenProfessionalId] = useState<string | null>(null);

  // Cliente: busca no CRM + opção de novo (nome/telefone livres).
  const [contactQuery, setContactQuery] = useState('');
  const [contacts, setContacts] = useState<ContactMatch[]>([]);
  const [contactId, setContactId] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [newClient, setNewClient] = useState(false);

  const [slotsResult, setSlotsResult] = useState<SlotsResult | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const requestKey = date ? slotsKey(date, serviceId, chosenProfessionalId, refreshKey) : null;
  const loadingSlots = requestKey !== null && slotsResult?.key !== requestKey;
  const slots = requestKey !== null && slotsResult?.key === requestKey ? slotsResult.slots : null;
  const slotsReasons =
    requestKey !== null && slotsResult?.key === requestKey ? slotsResult.reasons : [];
  const slotsError = requestKey !== null && slotsResult?.key === requestKey && slotsResult.error;

  // Busca de contatos com debounce simples (300ms) no CRM do tenant.
  useEffect(() => {
    if (!open) return;
    const query = contactQuery.trim();
    const delay = query.length > 0 ? 300 : 0;
    let alive = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/painel/agenda/contacts?query=${encodeURIComponent(query)}`, {
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error(`contacts: ${response.status}`);
          const json = (await response.json()) as ContactMatch[];
          if (!alive) return;
          setContacts(json);
        })
        .catch(() => {
          if (!alive) return;
          setContacts([]);
        });
    }, delay);
    return () => {
      alive = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [contactQuery, open]);

  useEffect(() => {
    if (!requestKey) return;
    const params = new URLSearchParams({ date });
    if (serviceId) params.set('serviceId', serviceId);
    if (chosenProfessionalId) params.set('professionalId', chosenProfessionalId);
    let alive = true;
    const controller = new AbortController();
    fetch(`/api/painel/agenda/slots?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`slots: ${response.status}`);
        const json = (await response.json()) as { date: string; slots: Slot[]; reasons?: string[] };
        if (!alive) return;
        setSlotsResult({
          key: requestKey,
          slots: json.slots,
          reasons: json.reasons ?? [],
          error: false,
        });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setSlotsResult({ key: requestKey, slots: [], reasons: [], error: true });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [requestKey, date, serviceId, chosenProfessionalId, refreshKey]);

  // Fecha ao concluir (gatilho: transição isPending true→false com ok —
  // evita o latch de ok→ok no 2º envio seguido).
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !isPending && state.ok) {
      onOpenChange(false);
      onChanged();
    }
    wasPending.current = isPending;
  }, [isPending, state.ok, onOpenChange, onChanged]);

  const professionalsAtTime = time
    ? (slots?.find((slot) => slot.time === time)?.professionals ?? [])
    : null;

  const professionalOptions =
    professionalsAtTime === null
      ? bookableProfessionals
      : bookableProfessionals.filter((professional) =>
          professionalsAtTime.some((available) => available.id === professional.id),
        );

  const effectiveProfessionalId =
    professionalsAtTime === null
      ? chosenProfessionalId !== null &&
        bookableProfessionals.some((professional) => professional.id === chosenProfessionalId)
        ? chosenProfessionalId
        : bookableProfessionals.length === 1
          ? (bookableProfessionals[0]?.id ?? '')
          : ''
      : professionalsAtTime.length === 1
        ? (professionalsAtTime[0]?.id ?? '')
        : chosenProfessionalId !== null &&
            professionalOptions.some((professional) => professional.id === chosenProfessionalId)
          ? chosenProfessionalId
          : '';

  const timePlaceholder = loadingSlots
    ? 'Carregando horários…'
    : !date
      ? 'Escolha a data primeiro'
      : slotsError
        ? 'Não foi possível carregar'
        : (slots ?? []).length === 0
          ? 'Nenhum horário livre nesta data'
          : 'Selecione o horário';

  // Foto ao lado do select reflete o profissional EFETIVO (vínculo
  // hora→profissional incluído), não só a escolha manual.
  const chosenProfessional = effectiveProfessionalId
    ? (bookableProfessionals.find((professional) => professional.id === effectiveProfessionalId) ??
      null)
    : null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(92vw,40rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-4 shadow-2xl outline-none sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-lg font-bold tracking-tight">
                Novo agendamento
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                Mesmas regras da IA: grade, bloqueios e serviços do profissional — o horário
                escolhido é revalidado na gravação.
              </Dialog.Description>
            </div>
          </div>

          <form
            key={state.ok && state.message ? `ok-${state.message}` : 'form'}
            action={action}
            noValidate
            className="mt-4 space-y-4"
          >
            {/* Cliente: existente (CRM) ou novo */}
            <div className="space-y-2 rounded-xl border border-border/60 p-3">
              <span className="text-xs font-medium text-muted-foreground">Cliente</span>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  placeholder="Buscar por nome ou telefone…"
                  value={contactQuery}
                  disabled={newClient}
                  onChange={(event) => setContactQuery(event.target.value)}
                  className={`${INPUT_CLASS} w-full disabled:opacity-60`}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-10 w-full shrink-0 sm:w-auto"
                  onClick={() => setNewClient((current) => !current)}
                >
                  <UserPlus className="size-4" data-icon="inline-start" aria-hidden="true" />
                  {newClient ? 'Usar cliente existente' : 'Novo cliente'}
                </Button>
              </div>

              {newClient ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    name="clientName"
                    placeholder="Nome do cliente"
                    maxLength={80}
                    value={clientName}
                    onChange={(event) => setClientName(event.target.value)}
                    className={`${INPUT_CLASS} w-full`}
                  />
                  <input
                    type="text"
                    name="clientPhone"
                    placeholder="Telefone (opcional)"
                    maxLength={30}
                    value={clientPhone}
                    onChange={(event) => setClientPhone(event.target.value)}
                    className={`${INPUT_CLASS} w-full`}
                  />
                </div>
              ) : (
                <ul className="space-y-1">
                  {contacts.length === 0 && contactQuery.trim().length === 0 ? (
                    <li className="text-sm text-muted-foreground">
                      Busque para vincular um contato do CRM (opcional).
                    </li>
                  ) : contacts.length === 0 ? (
                    <li className="text-sm text-muted-foreground">
                      Nenhum contato encontrado — use “Novo cliente”.
                    </li>
                  ) : null}
                  {contacts.map((contact) => {
                    const selected = contactId === contact.id;
                    return (
                      <li key={contact.id}>
                        <button
                          type="button"
                          onClick={() => setContactId(selected ? '' : contact.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                            selected
                              ? 'border-primary/50 bg-primary/10 text-foreground'
                              : 'border-border bg-background/40 text-muted-foreground hover:border-primary/30'
                          }`}
                        >
                          <span className="font-medium text-foreground">{contact.name}</span>
                          <span className="text-xs">{contact.phone ?? 'sem telefone'}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <input type="hidden" name="contactId" value={contactId} />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  Serviço
                </span>
                <select
                  name="serviceId"
                  className={`${INPUT_CLASS} w-full`}
                  value={serviceId}
                  onChange={(event) => {
                    setServiceId(event.target.value);
                    setTime('');
                  }}
                >
                  <option value="">Sem serviço</option>
                  {services.map((service) => (
                    <option key={service.id} value={service.id}>
                      {service.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  Profissional
                </span>
                <div className="flex items-center gap-2">
                  {chosenProfessional ? (
                    <ProfessionalAvatar
                      avatarUrl={chosenProfessional.avatarUrl}
                      name={chosenProfessional.name}
                      className="size-9 rounded-lg text-[10px]"
                    />
                  ) : null}
                  <select
                    name="professionalId"
                    className={`${INPUT_CLASS} w-full`}
                    value={effectiveProfessionalId}
                    onChange={(event) => {
                      const next = event.target.value || null;
                      // Re-seleção da opção que o vínculo hora→profissional já
                      // autopreencheu NÃO pode apagar o horário escolhido
                      // (mudança real de profissional continua zerando o
                      // horário, que é revalidado no servidor).
                      if (next === effectiveProfessionalId) return;
                      setChosenProfessionalId(next);
                      setTime('');
                    }}
                  >
                    {bookableProfessionals.length === 0 ? (
                      <option value="">Sem profissionais ativos</option>
                    ) : null}
                    <option value="">—</option>
                    {professionalOptions.map((professional) => (
                      <option key={professional.id} value={professional.id}>
                        {professional.name}
                      </option>
                    ))}
                  </select>
                </div>
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">Data</span>
                <input
                  type="date"
                  name="date"
                  required
                  value={date}
                  onChange={(event) => {
                    setDate(event.target.value);
                    setTime('');
                  }}
                  className={`${INPUT_CLASS} w-full`}
                />
              </label>
              <div className="block">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">
                    Horário
                  </span>
                  <select
                    name="time"
                    required
                    value={time}
                    disabled={!date || loadingSlots}
                    onChange={(event) => setTime(event.target.value)}
                    className={`${INPUT_CLASS} w-full disabled:opacity-60`}
                  >
                    <option value="">{timePlaceholder}</option>
                    {(slots ?? []).map((slot) => (
                      <option key={slot.time} value={slot.time}>
                        {slot.time}
                      </option>
                    ))}
                  </select>
                  {slotsReasons.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                      {slotsReasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  ) : null}
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!date || loadingSlots}
                  onClick={() => setRefreshKey((key) => key + 1)}
                  className="mt-1 h-auto gap-1.5 px-2 py-1 text-xs text-muted-foreground"
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  Atualizar horários
                </Button>
              </div>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">
                  Duração
                </span>
                <select name="durationMinutes" defaultValue="" className={`${INPUT_CLASS} w-full`}>
                  <option value="">Automática (serviço/profissional)</option>
                  {DURATION_OPTIONS.map((minutes) => (
                    <option key={minutes} value={minutes}>
                      {minutes} minutos
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">Status</span>
                <select name="status" defaultValue="CONFIRMED" className={`${INPUT_CLASS} w-full`}>
                  <option value="CONFIRMED">Confirmado</option>
                  <option value="PENDING">Pendente</option>
                </select>
              </label>
            </div>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Observações internas (opcional)
              </span>
              <textarea
                name="internalNotes"
                rows={2}
                maxLength={1000}
                placeholder="Visíveis só para a equipe — nunca para o cliente."
                className={`${INPUT_CLASS} h-auto w-full resize-y py-2`}
              />
            </label>

            {state.message ? (
              <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
            ) : null}
            {state.errors?.date?.[0] ? (
              <Banner tone="destructive">{state.errors.date[0]}</Banner>
            ) : null}
            {state.errors?.time?.[0] ? (
              <Banner tone="destructive">{state.errors.time[0]}</Banner>
            ) : null}

            <div className="flex justify-end gap-2">
              <Dialog.Close
                render={
                  <Button variant="outline" type="button">
                    Cancelar
                  </Button>
                }
              />
              <Button type="submit" disabled={isPending}>
                {isPending ? (
                  <>
                    <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
                    Agendando…
                  </>
                ) : (
                  <>
                    <CalendarPlus className="size-4" data-icon="inline-start" aria-hidden="true" />
                    Agendar
                  </>
                )}
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
