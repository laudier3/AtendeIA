import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { Badge } from '@smartatende/ui';

import { AppointmentActions } from '@/components/profissional/appointment-actions';
import { formatMinutes } from '@/components/profissional/appointment-card';
import { STATUS_LABELS_INTERNAL } from '@/components/profissional/status-labels';
import {
  getActiveProfessionalAccessByUser,
  getProfessionalAppointment,
} from '@/lib/agenda/professional-access';
import { getCurrentUser } from '@/lib/auth';

export const metadata: Metadata = { title: 'Atendimento' };

/**
 * Detalhe de UM atendimento do profissional: dados estritamente
 * necessários (cliente, horário, procedimento, status, descrição) +
 * ações gated pelas flags do acesso. Observações internas só aparecem
 * com canAddNotes (nota autorizada). Anti-IDOR: o id da URL é resolvido
 * escopado ao tenant+professionalId do ACESSO — ids de outros
 * profissionais caem em 404.
 */
export default async function ProfessionalAppointmentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await getCurrentUser();
  const access = user ? await getActiveProfessionalAccessByUser(user.id) : null;
  if (!access) return null;

  const appointment = await getProfessionalAppointment(access.tenantId, access.professionalId, id);
  if (!appointment) notFound();

  const dateLabel = new Date(`${appointment.date}T12:00:00`).toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  return (
    <section aria-label="Detalhe do atendimento" className="space-y-6">
      <Link
        href="/profissional"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Voltar
      </Link>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold capitalize tracking-tight">{dateLabel}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatMinutes(appointment.startMinutes)} · {appointment.durationMinutes} min
          </p>
        </div>
        <Badge className="ring-1">
          {STATUS_LABELS_INTERNAL[appointment.status] ?? appointment.status}
        </Badge>
      </header>

      <dl className="grid gap-3 rounded-2xl border border-border/60 bg-card/60 p-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-medium text-muted-foreground">Cliente</dt>
          <dd className="mt-0.5 text-sm font-semibold text-foreground">{appointment.clientName}</dd>
          {appointment.clientPhone ? (
            <dd className="text-xs text-muted-foreground">{appointment.clientPhone}</dd>
          ) : null}
        </div>
        <div>
          <dt className="text-xs font-medium text-muted-foreground">Procedimento</dt>
          <dd className="mt-0.5 text-sm font-semibold text-foreground">
            {appointment.serviceName ?? 'Sem procedimento vinculado'}
          </dd>
        </div>
        {appointment.notes ? (
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium text-muted-foreground">Descrição</dt>
            <dd className="mt-0.5 text-sm leading-relaxed text-foreground">{appointment.notes}</dd>
          </div>
        ) : null}
        {access.canAddNotes && appointment.internalNotes ? (
          <div className="sm:col-span-2">
            <dt className="text-xs font-medium text-muted-foreground">Nota autorizada</dt>
            <dd className="mt-0.5 text-sm leading-relaxed text-foreground">
              {appointment.internalNotes}
            </dd>
          </div>
        ) : null}
      </dl>

      <AppointmentActions
        appointmentId={appointment.id}
        status={appointment.status}
        internalNotes={appointment.internalNotes}
        canUpdateStatus={access.canUpdateStatus}
        canAddNotes={access.canAddNotes}
        canRequestChanges={access.canRequestChanges}
      />
    </section>
  );
}
