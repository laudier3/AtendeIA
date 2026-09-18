import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { Badge } from '@smartatende/ui';

import { CampaignForm } from '@/components/painel/campaign-form';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { formatRelativeTime } from '@/lib/analytics-core';
import { getEmailUsage } from '@/lib/email/usage';

export const metadata: Metadata = { title: 'Campanhas' };

/**
 * Campanhas de marketing (Fase 8, spec §35): só papéis de gestão
 * (OWNER/ADMIN/MANAGER). Envio real via Server Action; aqui o histórico
 * (últimas 20), a cota mensal do plano e o consumo de e-mails do mês
 * (EmailUsage — contador próprio, sobrevive a poda de logs).
 */
export default async function CampanhasPage() {
  const user = await requireTenantSession();
  if (!canManageTenant(user.tenant.role)) redirect('/painel');

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthlyLimit = Number(user.tenant.plan.limits['campaignsPerMonth'] ?? 0);

  const [campaigns, sentThisMonth, sentEmails] = await Promise.all([
    prisma.campaign.findMany({
      where: { tenantId: user.tenant.id },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        subject: true,
        status: true,
        sentAt: true,
        createdAt: true,
        _count: { select: { recipients: true } },
      },
    }),
    prisma.campaign.count({
      where: { tenantId: user.tenant.id, sentAt: { gte: monthStart } },
    }),
    getEmailUsage(user.tenant.id),
  ]);

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Campanhas</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          E-mails de marketing para os contatos da {user.tenant.name}. {sentEmails} e-mail(s)
          enviado(s) este mês.
        </p>
      </section>

      <section aria-label="Nova campanha">
        <CampaignForm sentThisMonth={sentThisMonth} monthlyLimit={monthlyLimit} />
      </section>

      <section aria-label="Histórico de campanhas">
        {campaigns.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
            <p className="text-sm font-medium text-foreground">Nenhuma campanha enviada</p>
            <p className="text-xs text-muted-foreground">
              A primeira campanha aparece aqui depois do envio.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card/60 px-2 py-1">
            {campaigns.map((campaign) => (
              <div key={campaign.id} className="flex flex-wrap items-center gap-3 px-3 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{campaign.subject}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {campaign._count.recipients}{' '}
                    {campaign._count.recipients === 1 ? 'destinatário' : 'destinatários'} ·{' '}
                    {formatRelativeTime(campaign.sentAt ?? campaign.createdAt)}
                  </span>
                </span>
                <Badge variant={campaign.status === 'SENT' ? 'default' : 'secondary'}>
                  {campaign.status === 'SENT' ? 'Enviada' : 'Rascunho'}
                </Badge>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
