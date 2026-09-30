import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@smartatende/database';
import { uuidSchema } from '@smartatende/validation';
import { Button } from '@smartatende/ui';
import { ArrowLeft, Users } from 'lucide-react';

import {
  WhatsAppCampaignForm,
  type CampaignFormContact,
  type CampaignFormOffer,
} from '@/components/painel/whatsapp-campaign-form';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { getBrazilDateParts } from '@/lib/agenda/scheduling-core';
import { listSitesWithChosenOffer } from '@/lib/sites/store';
import { loadWindowMap } from '@/lib/whatsapp/campaign-core';

export const metadata: Metadata = { title: 'Nova campanha' };
export const dynamic = 'force-dynamic';

const MAX_CONTACT_IDS = 500;

type SearchParams = Promise<{ contatos?: string | string[] }>;

/**
 * Nova campanha de WhatsApp (Fase 9): chega de Leads com ?contatos=uuids
 * (CSV). Cada id é validado como uuid e a POSSE é revalidada aqui —
 * contatos de outros tenants nunca aparecem nem entram na campanha.
 * A janela de 24h é uma ESTIMATIVA de hoje (o envio recalcula na hora H).
 */
export default async function NovaCampanhaPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireTenantSession();
  if (!canManageTenant(user.tenant.role)) redirect('/painel');

  const params = await searchParams;
  const rawCsv = Array.isArray(params.contatos) ? params.contatos[0] : params.contatos;

  // CSV de uuids: valida cada um, dedupe, cap 500 (mesma regra da action).
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of (rawCsv ?? '').split(',')) {
    const id = raw.trim();
    if (!id || ids.length >= MAX_CONTACT_IDS) continue;
    if (!uuidSchema.safeParse(id).success) continue;
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }

  if (ids.length === 0) {
    return (
      <div className="space-y-5">
        <section aria-label="Título">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Nova campanha</h2>
        </section>
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
          <Users className="size-8 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">Nenhum contato selecionado</p>
          <p className="text-xs text-muted-foreground">
            Marque os contatos em Leads e toque em &quot;Criar campanha&quot;.
          </p>
          <Button
            variant="outline"
            render={
              <Link href="/painel/leads" prefetch={false}>
                <ArrowLeft data-icon="inline-start" aria-hidden="true" />
                Voltar para Leads
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const tenantId = user.tenant.id;
  const now = new Date();

  // Contatos do tenant com telefone (o filtro de opt-out fica na action —
  // aqui só a exibição). A lista segue a ordem da seleção original.
  const [contacts, sites, windowMap] = await Promise.all([
    prisma.contact.findMany({
      where: { tenantId, id: { in: ids }, phone: { not: null } },
      select: { id: true, name: true, phone: true },
    }),
    listSitesWithChosenOffer(tenantId),
    loadWindowMap(tenantId, ids, now),
  ]);
  const byId = new Map(contacts.map((contact) => [contact.id, contact]));
  const orderedContacts = ids.flatMap((id) =>
    byId.has(id) ? [byId.get(id) as CampaignFormContact] : [],
  );

  if (orderedContacts.length === 0) {
    return (
      <div className="space-y-5">
        <section aria-label="Título">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Nova campanha</h2>
        </section>
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-card/40 px-4 py-16 text-center">
          <p className="text-sm font-medium text-foreground">Nenhum contato com WhatsApp</p>
          <p className="text-xs text-muted-foreground">
            Os contatos selecionados não têm telefone cadastrado. Adicione o WhatsApp em Leads.
          </p>
          <Button
            variant="outline"
            render={
              <Link href="/painel/leads" prefetch={false}>
                <ArrowLeft data-icon="inline-start" aria-hidden="true" />
                Voltar para Leads
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  // Ofertas: a ESCOLHIDA (isChosen) de cada site da biblioteca.
  const offers: CampaignFormOffer[] = sites.flatMap((site) =>
    site.offers
      .filter((offer) => offer.isChosen)
      .map((offer) => ({
        id: offer.id,
        siteId: site.id,
        siteUrl: site.url,
        siteTitle: site.title,
        kind: offer.kind,
        name: offer.name,
        imageUrl: offer.imageUrl,
        priceLabel: offer.priceLabel,
      })),
  );

  const today = getBrazilDateParts(now).date;
  const skipped = ids.length - orderedContacts.length;

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Nova campanha de WhatsApp</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {orderedContacts.length}{' '}
          {orderedContacts.length === 1 ? 'contato selecionado' : 'contatos selecionados'} ·{' '}
          {skipped > 0 ? `${skipped} sem WhatsApp ignorado(s) · ` : ''}agendamento em Brasília.
        </p>
      </section>

      <WhatsAppCampaignForm
        contacts={orderedContacts}
        offers={offers}
        windowCount={windowMap.size}
        today={today}
      />
    </div>
  );
}
