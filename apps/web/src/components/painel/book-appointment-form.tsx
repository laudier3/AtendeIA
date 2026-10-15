'use client';

import { useActionState } from 'react';
import { CalendarPlus, Loader2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { bookAppointmentAction, type BookAppointmentState } from '@/app/actions/agenda';
import { Banner } from '@/components/auth/fields';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

export type BookingServiceOption = { id: string; name: string };
export type BookingProfessionalOption = { id: string; name: string };

/**
 * Agendamento manual no painel (Feature 5) — qualquer membro do tenant.
 * Mesmas regras da IA (grade, bloqueios, vínculo de serviço, corrida de
 * slot): tudo validado no backend; aqui só o formulário.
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

  return (
    <form action={action} noValidate className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">Data</span>
          <input type="date" name="date" required className={`${INPUT_CLASS} w-full`} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">Horário</span>
          <input type="time" name="time" required step={1800} className={`${INPUT_CLASS} w-full`} />
        </label>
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
          <select name="serviceId" className={`${INPUT_CLASS} w-full`} defaultValue="">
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
            // defaultValue só vale na montagem: o key força a remontagem
            // quando a lista muda (router.refresh após cadastrar o 1º
            // profissional), senão o auto-select não surte efeito.
            key={professionals.map((professional) => professional.id).join(',')}
            defaultValue={professionals.length === 1 ? professionals[0]?.id : ''}
          >
            {professionals.length === 0 ? <option value="">Sem profissionais</option> : null}
            <option value="">—</option>
            {professionals.map((professional) => (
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
