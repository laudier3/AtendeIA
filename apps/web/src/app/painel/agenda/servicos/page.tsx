import type { Metadata } from 'next';
import { Store } from 'lucide-react';

import { ServicesManager } from '@/components/painel/services-manager';
import { listServiceCategories, listServices } from '@/lib/agenda/services';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Serviços — Agenda' };

/**
 * Catálogo central de serviços e produtos (spec de evolução §1): fonte
 * única da agenda, dos procedimentos por profissional e da IA. Produto
 * puro nunca vira agendamento; duração/intervalo opcionais (e-commerce).
 * Edição restrita a Dono/Admin/Gerente — tudo revalidado no servidor.
 */
export default async function AgendaServicesPage() {
  const user = await requireTenantSession();
  const tenantId = user.tenant.id;
  const canEdit = canManageTenant(user.tenant.role);

  const [services, categories] = await Promise.all([
    listServices(tenantId, { includeInactive: true }),
    listServiceCategories(tenantId),
  ]);

  return (
    <section
      aria-label="Serviços"
      className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
          <Store className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold tracking-tight">Serviços e produtos</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            O catálogo central usado pela agenda, pelos profissionais e pela IA. Desativar oculta
            dos agendamentos sem apagar o histórico.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            Sua loja pública:{' '}
            <a
              href={`https://smartatende.com/loja/${user.tenant.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              smartatende.com/loja/{user.tenant.slug}
            </a>{' '}
            — produtos marcados como “Produto” aparecem lá com foto, preço e botão de pedir pelo
            WhatsApp.
          </p>
        </div>
      </div>

      <div className="mt-5">
        <ServicesManager services={services} categories={categories} canEdit={canEdit} />
      </div>
    </section>
  );
}
