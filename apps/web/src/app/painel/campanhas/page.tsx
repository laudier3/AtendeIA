import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { Badge, Button, cn } from '@smartatende/ui';
import { CalendarClock, ClipboardList, Pencil, Plus } from 'lucide-react';

import { CampaignForm } from '@/components/painel/campaign-form';
import { CancelCampaignButton } from '@/components/painel/cancel-campaign-button';
import {
  CAMPAIGN_CHANNEL_LABELS,
  CAMPAIGN_STATUS_LABELS,
  type CampaignChannelKey,
  type CampaignStatusKey,
} from '@/components/painel/labels';
import { PlansSection } from '@/components/painel/marketing/plans-section';
import { SegmentsSection } from '@/components/painel/marketing/segments-section';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { formatRelativeTime } from '@/lib/analytics-core';
import { getEmailUsage } from '@/lib/email/usage';
import { formatBrazilDateTime } from '@/lib/agenda/scheduling-core';
import { listSitesWithChosenOffer, toCampaignOfferOptions } from '@/lib/sites/store';
import { getMonthlyQuota } from '@/lib/whatsapp/campaigns-server';

export const metadata: Metadata = { title: 'Marketing Autônomo' };
export const dynamic = 'force-dynamic';

type SearchParams = Promise<{ aba?: string | string[] }>;

/** Valida ?aba= com allowlist — campanhas (padrão) | planejamento | segmentos. */
function parseAba(raw: string | string[] | undefined): 'campanhas' | 'planejamento' | 'segmentos' {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'planejamento') return 'planejamento';
  if (value === 'segmentos') return 'segmentos';
  return 'campanhas';
}

function MarketingTabs({ aba }: { aba: 'campanhas' | 'planejamento' | 'segmentos' }) {
  return (
    <nav
      aria-label="Seções do marketing"
      className="flex w-fit flex-wrap gap-1 rounded-lg border border-border bg-muted/40 p-0.5"
    >
      <Link
        href="/painel/campanhas"
        aria-current={aba === 'campanhas' ? 'page' : undefined}
        className={cn(
          'rounded-md px-3 py-1.5 text-xs font-medium outline-none transition-colors',
          'focus-visible:ring-3 focus-visible:ring-ring/50',
          aba === 'campanhas'
            ? 'bg-primary text-primary-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        Campanhas
      </Link>
      <Link
        href="/painel/campanhas?aba=planejamento"
        aria-current={aba === 'planejamento' ? 'page' : undefined}
        className={cn(
          'rounded-md px-3 py-1.5 text-xs font-medium outline-none transition-colors',
          'focus-visible:ring-3 focus-visible:ring-ring/50',
          aba === 'planejamento'
            ? 'bg-primary text-primary-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        Planejamento da IA
      </Link>
      <Link
        href="/painel/campanhas?aba=segmentos"
        aria-current={aba === 'segmentos' ? 'page' : undefined}
        className={cn(
          'rounded-md px-3 py-1.5 text-xs font-medium outline-none transition-colors',
          'focus-visible:ring-3 focus-visible:ring-ring/50',
          aba === 'segmentos'
            ? 'bg-primary text-primary-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        Segmentos
      </Link>
    </nav>
  );
}

const STATUS_BADGE: Record<CampaignStatusKey, 'default' | 'outline' | 'secondary'> = {
  DRAFT: 'secondary',
  SENT: 'default',
  SCHEDULED: 'outline',
  SENDING: 'default',
  CANCELLED: 'secondary',
  FAILED: 'secondary',
};

/** Título de exibição: assunto no e-mail; oferta/conteúdo no WhatsApp. */
function campaignTitle(campaign: {
  subject: string | null;
  offerTitle: string | null;
  content: string;
}): string {
  if (campaign.subject) return campaign.subject;
  if (campaign.offerTitle) return campaign.offerTitle;
  return campaign.content.slice(0, 80) || 'Campanha';
}

/**
 * Marketing Autônomo (nov/2026 — antes "Campanhas"): campanhas manuais
 * intactas (e-mail + WhatsApp) + planejamento por IA (planos/campanhas
 * aprováveis) + segmentação comportamental. A execução de QUALQUER
 * campanha — manual ou da IA — passa pelo mesmo pipeline real.
 */
export default async function CampanhasPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireTenantSession();
  if (!canManageTenant(user.tenant.role)) redirect('/painel');
  const params = await searchParams;
  const aba = parseAba(params.aba);

  if (aba === 'planejamento') {
    return (
      <div className="space-y-5">
        <MarketingTabs aba="planejamento" />
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Planejamento da IA</h2>
        <PlansSection tenantId={user.tenant.id} />
      </div>
    );
  }

  if (aba === 'segmentos') {
    return (
      <div className="space-y-5">
        <MarketingTabs aba="segmentos" />
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Segmentos</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Públicos comportamentais com critérios transparentes e tamanho real — usados pelas
          campanhas da IA e recalculados na hora da aprovação.
        </p>
        <SegmentsSection tenantId={user.tenant.id} />
      </div>
    );
  }

  const [campaigns, quota, sentEmails, sites] = await Promise.all([
    prisma.campaign.findMany({
      where: { tenantId: user.tenant.id },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        channel: true,
        subject: true,
        status: true,
        content: true,
        sentAt: true,
        scheduledAt: true,
        createdAt: true,
        templateName: true,
        offerTitle: true,
        objective: true,
        aiGeneratedAt: true,
        _count: { select: { recipients: true } },
      },
    }),
    getMonthlyQuota(user.tenant.id),
    getEmailUsage(user.tenant.id),
    listSitesWithChosenOffer(user.tenant.id),
  ]);

  return (
    <div className="space-y-5">
      <MarketingTabs aba="campanhas" />
      <section aria-label="Título">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Marketing Autônomo</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              E-mail e WhatsApp de marketing para os contatos da {user.tenant.name}. {quota.used} de{' '}
              {quota.limit} campanha(s) usada(s) este mês ({sentEmails} e-mail(s) enviado(s)). A IA
              planeja na aba “Planejamento da IA” — você aprova tudo.
            </p>
          </div>
          <Button
            variant="outline"
            render={
              <Link href="/painel/leads" prefetch={false}>
                <Plus data-icon="inline-start" aria-hidden="true" />
                Campanha de WhatsApp
              </Link>
            }
          />
        </div>
      </section>

      <section aria-label="Nova campanha de e-mail">
        <CampaignForm
          sentThisMonth={quota.used}
          monthlyLimit={quota.limit}
          offers={toCampaignOfferOptions(sites)}
        />
      </section>

      <section aria-label="Histórico de campanhas">
        {campaigns.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
            <p className="text-sm font-medium text-foreground">Nenhuma campanha criada</p>
            <p className="text-xs text-muted-foreground">
              Envie um e-mail acima ou selecione contatos em Leads para uma campanha de WhatsApp
              agendada.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card/60 px-2 py-1">
            {campaigns.map((campaign) => {
              const status = campaign.status as CampaignStatusKey;
              const isScheduledWhatsApp =
                campaign.channel === 'WHATSAPP' && campaign.status === 'SCHEDULED';
              return (
                <div key={campaign.id} className="flex flex-wrap items-center gap-3 px-3 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {campaignTitle(campaign)}
                      </span>
                      <Badge variant="outline">
                        {CAMPAIGN_CHANNEL_LABELS[campaign.channel as CampaignChannelKey]}
                      </Badge>
                      {campaign.templateName ? (
                        <Badge variant="secondary">{campaign.templateName}</Badge>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {campaign._count.recipients}{' '}
                      {campaign._count.recipients === 1 ? 'destinatário' : 'destinatários'} ·{' '}
                      {campaign.scheduledAt ? (
                        <>
                          <CalendarClock
                            className="inline size-3 -translate-y-px"
                            aria-hidden="true"
                          />{' '}
                          {formatBrazilDateTime(campaign.scheduledAt)}
                        </>
                      ) : (
                        formatRelativeTime(campaign.sentAt ?? campaign.createdAt)
                      )}
                    </span>
                  </span>
                  <Badge variant={STATUS_BADGE[status]}>{CAMPAIGN_STATUS_LABELS[status]}</Badge>
                  {isScheduledWhatsApp ? (
                    <>
                      <Button
                        variant="ghost"
                        className="h-8 px-2 text-xs"
                        render={
                          <Link href={`/painel/campanhas/${campaign.id}/editar`} prefetch={false}>
                            <Pencil data-icon="inline-start" aria-hidden="true" />
                            Editar
                          </Link>
                        }
                      />
                      <CancelCampaignButton campaignId={campaign.id} />
                    </>
                  ) : null}
                  <Button
                    variant="ghost"
                    className="h-8 px-2 text-xs"
                    render={
                      <Link href={`/painel/campanhas/${campaign.id}`} prefetch={false}>
                        <ClipboardList data-icon="inline-start" aria-hidden="true" />
                        Relatório
                      </Link>
                    }
                  />
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
