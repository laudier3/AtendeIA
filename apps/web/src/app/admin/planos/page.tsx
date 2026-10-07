import { CreatePlanForm, PlanRowActions } from '@/components/admin/admin-actions';
import { AdminBadge, AdminList, AdminPageHeader } from '@/components/admin/admin-ui';
import { listAdminPlans } from '@/lib/admin/admin-core';
import { formatPrice } from '@/lib/format';

export const metadata = { title: 'Planos' };

/** Planos e preços — nunca mexe em assinaturas existentes (spec §9). */
export default async function AdminPlansPage() {
  const plans = await listAdminPlans();

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="Planos"
        description="Preços e limites vivem no banco — editar um plano não altera assinaturas existentes. Desativar um plano o tira do catálogo e CANCELA as assinaturas ativas dele (com confirmação)."
      />

      <CreatePlanForm />

      <AdminList>
        {plans.map((plan) => (
          <div key={plan.id} className="flex flex-wrap items-center gap-3 rounded-xl px-3 py-3">
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {plan.name}
                <AdminBadge variant="outline">{plan.code}</AdminBadge>
                {plan.active ? (
                  <AdminBadge variant="default">Ativo</AdminBadge>
                ) : (
                  <AdminBadge variant="secondary">Inativo</AdminBadge>
                )}
              </span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {formatPrice(plan.priceCents)}/mês · {plan._count.tenants} assinante
                {plan._count.tenants === 1 ? '' : 's'} · limites: {JSON.stringify(plan.limits)}
              </span>
            </span>
            <span className="shrink-0">
              <PlanRowActions
                planId={plan.id}
                active={plan.active}
                activeSubscriptions={plan._count.subscriptions}
              />
            </span>
          </div>
        ))}
      </AdminList>
    </div>
  );
}
