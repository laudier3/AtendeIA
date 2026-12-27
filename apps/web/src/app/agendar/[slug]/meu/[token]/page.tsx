import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { ClientAppointmentManager } from '@/components/booking/client-appointment-manager';
import { OfflineBanner } from '@/components/shared/offline-banner';
import { getClientAppointment } from '@/lib/agenda/client-booking';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Meu agendamento', robots: { index: false } };

/** Link seguro "meu agendamento": o cliente vê o horário e remarca/cancela
 * sozinho, respeitando as regras da empresa (antecedência mínima etc.). */
export default async function ClientAppointmentPage({
  params,
}: {
  params: Promise<{ slug: string; token: string }>;
}) {
  const { token } = await params;
  const appointment = await getClientAppointment(token);
  if (!appointment) notFound();

  return (
    <main className="flex min-h-dvh flex-col items-center bg-background px-4 py-6">
      <OfflineBanner />
      <div className="w-full max-w-md">
        <ClientAppointmentManager initial={appointment} />
      </div>
    </main>
  );
}
