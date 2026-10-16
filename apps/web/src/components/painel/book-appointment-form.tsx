'use client';

import { useEffect, useState } from 'react';
import { useActionState } from 'react';
import { CalendarPlus, Loader2, RefreshCw } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { bookAppointmentAction, type BookAppointmentState } from '@/app/actions/agenda';
import { Banner } from '@/components/auth/fields';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

export type BookingServiceOption = { id: string; name: string };
export type BookingProfessionalOption = { id: string; name: string };

/** Resposta do endpoint de horários livres (vínculo hora→funcionário). */
type Slot = { time: string; professionals: { id: string; name: string }[] };

/** Resultado de um fetch de horários, com a chave da seleção que o
 * produziu (o resultado antigo fica obsoleto quando a seleção muda). */
type SlotsResult = { key: string; slots: Slot[]; error: boolean };

/** Chave da seleção que produz uma lista de horários. */
function slotsKey(
  date: string,
  serviceId: string,
  chosenProfessionalId: string | null,
  refreshKey: number,
): string {
  return [date, serviceId, chosenProfessionalId ?? '', refreshKey].join('|');
}

/**
 * Agendamento manual no painel (Feature 5) — qualquer membro do tenant.
 * O horário NÃO é digitado: a data escolhida carrega do backend os
 * horários livres COM quem atende em cada um (grade, bloqueios, ocupação
 * e vínculo de serviço — o mesmo cálculo da IA). Hora com UM profissional
 * disponível vincula sozinho; com vários, o select de profissional mostra
 * só os disponíveis na hora. O backend continua validando tudo de novo
 * (aqui é só o formulário — nunca confiar no client para autorização).
 */
export function BookAppointmentForm({
  services,
  professionals,
}: {
  services: readonly BookingServiceOption[];
  professionals: readonly BookingProfessionalOption[];
}) {
  const [state, action, isPending] = useActionState<BookAppointmentState, FormData>(
    bookAppointmentAction,
    {},
  );

  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [serviceId, setServiceId] = useState('');
  // null = usuário ainda não escolheu manualmente (o auto-vínculo da hora
  // é derivado no render — sem setState em efeito).
  const [chosenProfessionalId, setChosenProfessionalId] = useState<string | null>(null);

  // Resultado do ÚLTIMO fetch de horários. Carregando/lista/erro são
  // DERIVADOS no render comparando a chave do resultado com a seleção
  // atual — o efeito só chama setState dentro do callback assíncrono do
  // fetch (regra react-hooks/set-state-in-effect).
  const [slotsResult, setSlotsResult] = useState<SlotsResult | null>(null);
  // Refetch manual: a lista envelhece quando alguém agenda em paralelo
  // (IA, outro membro) ou um bloqueio muda no servidor — o botão
  // "Atualizar horários" re-dispara o fetch sem trocar os campos.
  const [refreshKey, setRefreshKey] = useState(0);

  // Chave da seleção atual (null = sem data escolhida).
  const requestKey = date ? slotsKey(date, serviceId, chosenProfessionalId, refreshKey) : null;
  // Carregando = há data e o último resultado não é da seleção atual.
  const loadingSlots = requestKey !== null && slotsResult?.key !== requestKey;
  // null = sem data escolhida; [] + !slotsError = data sem horário livre.
  const slots = requestKey !== null && slotsResult?.key === requestKey ? slotsResult.slots : null;
  const slotsError = requestKey !== null && slotsResult?.key === requestKey && slotsResult.error;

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
        const json = (await response.json()) as { date: string; slots: Slot[] };
        if (!alive) return;
        setSlotsResult({ key: requestKey, slots: json.slots, error: false });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setSlotsResult({ key: requestKey, slots: [], error: true });
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [requestKey, date, serviceId, chosenProfessionalId, refreshKey]);

  // Quem atende na hora escolhida (null = hora não escolhida ainda).
  const professionalsAtTime = time
    ? (slots?.find((slot) => slot.time === time)?.professionals ?? [])
    : null;

  // Com hora escolhida, o select de profissional só oferece quem está
  // disponível NAQUELA hora; sem hora, todos os ativos.
  const professionalOptions =
    professionalsAtTime === null
      ? professionals
      : professionals.filter((professional) =>
          professionalsAtTime.some((available) => available.id === professional.id),
        );

  // Valor efetivo do profissional (derivado no render): hora com UM
  // disponível → vínculo automático; com vários → a escolha manual entre
  // os disponíveis; sem hora → escolha manual, ou auto quando a empresa
  // tem um único profissional.
  const effectiveProfessionalId =
    professionalsAtTime === null
      ? chosenProfessionalId !== null &&
        professionals.some((professional) => professional.id === chosenProfessionalId)
        ? chosenProfessionalId
        : professionals.length === 1
          ? (professionals[0]?.id ?? '')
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

  return (
    // O key remonta o form após sucesso: zera data/hora (como o reset de
    // campos não-controlados do React 19 fazia) e descarta a lista de
    // horários já obsoleta (o slot recém-ocupado sai do catálogo).
    <form
      key={state.ok && state.message ? `ok-${state.message}` : 'form'}
      action={action}
      noValidate
      className="space-y-4"
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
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
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Horário</span>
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
            {professionalsAtTime !== null && professionalsAtTime.length > 0 ? (
              <span className="mt-1 block text-xs text-muted-foreground">
                {professionalsAtTime.length === 1
                  ? `Disponível com ${professionalsAtTime[0]?.name} nesta hora.`
                  : `${professionalsAtTime.length} profissionais livres nesta hora — escolha abaixo.`}
              </span>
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
            Cliente (opcional)
          </span>
          <input
            type="text"
            name="clientName"
            placeholder="Nome de quem marcou"
            maxLength={80}
            className={`${INPUT_CLASS} w-full`}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">
            Serviço (opcional)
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
            <option value="">—</option>
            {services.map((service) => (
              <option key={service.id} value={service.id}>
                {service.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">Profissional</span>
          <select
            name="professionalId"
            className={`${INPUT_CLASS} w-full`}
            value={effectiveProfessionalId}
            onChange={(event) => {
              setChosenProfessionalId(event.target.value || null);
              setTime('');
            }}
          >
            {professionals.length === 0 ? <option value="">Sem profissionais</option> : null}
            <option value="">—</option>
            {professionalOptions.map((professional) => (
              <option key={professional.id} value={professional.id}>
                {professional.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}
      {state.errors?.date?.[0] ? <Banner tone="destructive">{state.errors.date[0]}</Banner> : null}
      {state.errors?.time?.[0] ? <Banner tone="destructive">{state.errors.time[0]}</Banner> : null}

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Agendando…
            </>
          ) : (
            <>
              <CalendarPlus className="size-4" data-icon="inline-start" aria-hidden="true" />
              Agendar manualmente
            </>
          )}
        </Button>
        <p className="text-xs text-muted-foreground">
          Confirmado na hora, como a IA faria — vale a grade e os bloqueios do profissional.
        </p>
      </div>
    </form>
  );
}
