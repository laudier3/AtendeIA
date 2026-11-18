import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Badge, Button } from '@smartatende/ui';
import { ArrowLeft, ExternalLink } from 'lucide-react';

import {
  CAMPAIGN_CHANNEL_LABELS,
  CAMPAIGN_STATUS_LABELS,
  RECIPIENT_ERROR_LABELS,
  RECIPIENT_STATUS_LABELS,
  formatContactPhone,
  type CampaignChannelKey,
  type CampaignStatusKey,
  type RecipientErrorKey,
  type RecipientStatusKey,
} from '@/components/painel/labels';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { formatBrazilDateTime } from '@/lib/agenda/scheduling-core';
import { getCampaignReport } from '@/lib/whatsapp/campaigns-server';
import { RetryCampaignButton } from '@/components/painel/retry-campaign-button';
import { CampaignAnalysisSection } from '@/components/painel/marketing/campaign-analysis-section';

export const metadata: Metadata = { title: 'Relatório da campanha' };
export const dynamic = 'force-dynamic';

const RECIPIENT_BADGE: Record<RecipientStatusKey, 'default' | 'outline' | 'secondary'> = {
  PENDING: 'outline',
  SENT: 'default',
  FAILED: 'secondary',
  OPTED_OUT: 'secondary',
};

type SearchParams = Promise<{ id: string }>;

/**
 * Relatório de UMA campanha do tenant (anti-IDOR no getCampaignReport):
 * cabeçalho com snapshot da oferta, contadores e tabela de destinatários
 * com o motivo traduzido. E-mail e WhatsApp usam a mesma página.
 */
export default async function CampanhaRelatorioPage({ params }: { params: SearchParams }) {
  const user = await requireTenantSession();
  if (!canManageTenant(user.tenant.role)) redirect('/painel');

  const { id } = await params;
  const report = await getCampaignReport(user.tenant.id, id);
  if (!report) notFound();

  const status = report.status as CampaignStatusKey;
  const channel = report.channel as CampaignChannelKey;
  const outOfWindow = report.rows.filter((row) => row.error === 'FORA_DA_JANELA_24H').length;
  const title = report.offerTitle ?? report.content.slice(0, 80) ?? 'Campanha';

  return (
    <div className="space-y-5">
      <section aria-label="Cabeçalho do relatório">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex flex-wrap items-center gap-2 text-2xl font-bold tracking-tight sm:text-3xl">
              {title}
              <Badge variant="outline">{CAMPAIGN_CHANNEL_LABELS[channel]}</Badge>
              <Badge variant="secondary">{CAMPAIGN_STATUS_LABELS[status]}</Badge>
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {report.scheduledAt
                ? `Agendada para ${formatBrazilDateTime(new Date(report.scheduledAt))}`
                : null}
              {report.scheduledAt && report.sentAt && status === 'SENT' ? ' · ' : null}
              {report.sentAt && status === 'SENT'
                ? `Enviada em ${formatBrazilDateTime(new Date(report.sentAt))}`
                : null}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {status === 'FAILED' && report.channel === 'WHATSAPP' ? (
              <RetryCampaignButton campaignId={report.id} />
            ) : null}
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
        </div>
      </section>

      {report.offerTitle ? (
        <section
          aria-label="Oferta da campanha"
          className="flex flex-wrap items-center gap-3 rounded-2xl border border-border/60 bg-card/60 px-4 py-3"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{report.offerTitle}</span>
            {report.offerPriceLabel ? (
              <span className="block truncate text-xs text-primary">{report.offerPriceLabel}</span>
            ) : null}
          </span>
          {report.offerUrl ? (
            <Button
              variant="ghost"
              className="h-8 px-2 text-xs"
              render={
                <Link href={report.offerUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink data-icon="inline-start" aria-hidden="true" />
                  Ver oferta
                </Link>
              }
            />
          ) : null}
        </section>
      ) : null}

      <section aria-label="Contadores" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'Enviadas', value: report.counts.sent },
          { label: 'Falharam', value: report.counts.failed },
          { label: 'Fora da janela', value: outOfWindow },
          { label: 'Opt-out', value: report.counts.optedOut },
          { label: 'Pendentes', value: report.counts.pending },
        ].map((counter) => (
          <div
            key={counter.label}
            className="rounded-2xl border border-border/60 bg-card/60 px-4 py-3 text-center"
          >
            <span className="block text-2xl font-bold tracking-tight">{counter.value}</span>
            <span className="block text-xs text-muted-foreground">{counter.label}</span>
          </div>
        ))}
      </section>

      <section aria-label="Mensagem enviada" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">Mensagem</h3>
        <p className="whitespace-pre-wrap rounded-2xl border border-border/60 bg-card/60 px-4 py-3 text-sm">
          {report.content}
        </p>{' '}
        {report.templateName ? (
          <p className="text-xs text-muted-foreground">
            Template: <code>{report.templateName}</code>
          </p>
        ) : null}
      </section>

      <section aria-label="Destinatários" className="space-y-2">
        <h3 className="text-sm font-semibold tracking-tight">
          Destinatários ({report.rows.length})
        </h3>
        {report.rows.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border bg-card/40 px-4 py-8 text-center text-xs text-muted-foreground">
            Nenhum destinatário nesta campanha.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-border/60 bg-card/60">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead>
                <tr className="border-b border-border/60 text-xs text-muted-foreground">
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Contato
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Telefone
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Motivo
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Enviado em
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {report.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-4 py-2.5 font-medium">{row.name ?? '—'}</td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {formatContactPhone(row.phone)}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant={RECIPIENT_BADGE[row.status]}>
                        {RECIPIENT_STATUS_LABELS[row.status]}
                      </Badge>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-muted-foreground">
                      {row.error
                        ? (RECIPIENT_ERROR_LABELS[row.error as RecipientErrorKey] ?? row.error)
                        : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-muted-foreground">
                      {row.sentAt ? formatBrazilDateTime(new Date(row.sentAt)) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <CampaignAnalysisSection tenantId={user.tenant.id} campaignId={report.id} />
    </div>
  );
}
