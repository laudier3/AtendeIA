import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PublicBookingWizard } from '@/components/booking/public-booking-wizard';
import { OfflineBanner } from '@/components/shared/offline-banner';
import { getPublicBookingInfo } from '@/lib/public-booking';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const info = await getPublicBookingInfo(slug);
  if (!info) return { title: 'Agendamento não encontrado' };
  return { title: `Agendar com ${info.name}`, robots: { index: false } };
}

/**
 * Link público de agendamento por empresa (/agendar/[slug]) — o mesmo link
 * serve bio do Instagram, Google Meu Negócio e QR Code. Mobile-first:
 * escolher serviço → profissional → dia → horário → nome/WhatsApp →
 * confirmar, sem baixar nada. Exposição mínima (só nome, catálogo ativo e
 * horários) e reserva validada no servidor.
 */
export default async function PublicBookingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const info = await getPublicBookingInfo(slug);
  if (!info) notFound();

  return (
    <main className="flex min-h-dvh flex-col items-center bg-background px-4 py-6">
      <OfflineBanner />
      <div className="w-full max-w-md">
        <header className="mb-5 text-center">
          <h1 className="text-xl font-bold tracking-tight">{info.name}</h1>
          <p className="mt-1 text-sm text-muted-foreground">Agendamento online</p>
        </header>

        {info.acceptsBookings ? (
          <PublicBookingWizard info={info} />
        ) : (
          <div className="rounded-2xl border border-border/70 bg-card p-6 text-center">
            <p className="text-sm text-muted-foreground">{info.unavailableReason}</p>
          </div>
        )}

        <footer className="mt-8 text-center text-[11px] text-muted-foreground">
          Agenda online fornecida por{' '}
          <a
            href="https://smartatende.com"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-primary"
          >
            smartatende.com
          </a>
        </footer>
      </div>
    </main>
  );
}
