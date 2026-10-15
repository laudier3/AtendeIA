import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { Button } from '@smartatende/ui';
import { ArrowLeft } from 'lucide-react';

import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { brazilDatePartsFromUtc, getBrazilDateParts } from '@/lib/agenda/scheduling-core';
import { listSitesWithChosenOffer, toCampaignOfferOptions } from '@/lib/sites/store';
import {
  WhatsAppCampaignEditForm,
  type WhatsAppCampaignEditData,
} from '@/components/painel/whatsapp-campaign-edit-form';
import type { CampaignFormOffer } from '@/components/painel/whatsapp-campaign-form';

export const metadata: Metadata = { title: 'Editar campanha' };
export const dynamic = 'force-dynamic';

type PageParams = Promise<{ id: string }>;

/**
 * Edição de campanha de WhatsApp AGENDADA: carrega o snapshot atual e
 * TODOS os links da biblioteca (o dono pode trocar ou remover o link).
 * Só SCHEDULED — a lib revalida na action (corrida com o envio).
 */
export default async function EditarCampanhaPage({ params }: { params: PageParams }) {
  const user = await requireTenantSession();
  if (!canManageTenant(user.tenant.role)) redirect('/painel');

  const { id } = await params;
  const tenantId = user.tenant.id;

  const [campaign, sites] = await Promise.all([
    prisma.campaign.findFirst({
      where: { id, tenantId, channel: 'WHATSAPP' },
      select: {
        id: true,
        content: true,
        status: true,
        scheduledAt: true,
        templateName: true,
        templateLanguage: true,
        offerId: true,
        _count: { select: { recipients: true } },
      },
    }),
    listSitesWithChosenOffer(tenantId),
  ]);

  if (!campaign) notFound();
  if (campaign.status !== 'SCHEDULED') {
    redirect(`/painel/campanhas/${campaign.id}`);
  }

  const parts = brazilDatePartsFromUtc(campaign.scheduledAt as Date);
  const editData: WhatsAppCampaignEditData = {
    campaignId: campaign.id,
    content: campaign.content,
    offerId: campaign.offerId,
    templateName: campaign.templateName,
    templateLanguage: campaign.templateLanguage,
    scheduleDate: parts.date,
    scheduleTime: parts.time,
    recipientCount: campaign._count.recipients,
  };

  // Todos os links cadastrados, destaque primeiro (mesma derivação da
  // página de criação).
  const offers: CampaignFormOffer[] = toCampaignOfferOptions(sites);

  const today = getBrazilDateParts(new Date()).date;

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">
              Editar campanha de WhatsApp
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Troque o link, o texto, o template ou o horário antes do envio.
            </p>
          </div>
          <Button
            variant="outline"
            render={
              <Link href="/painel/campanhas" prefetch={false}>
                <ArrowLeft data-icon="inline-start" aria-hidden="true" />
                Voltar
              </Link>
            }
          />
        </div>
      </section>

      <WhatsAppCampaignEditForm campaign={editData} offers={offers} today={today} />
    </div>
  );
}
