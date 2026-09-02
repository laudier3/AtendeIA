import type { Metadata } from 'next';
import Link from 'next/link';
import { Building2, Lock, UserRound } from 'lucide-react';

import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@atendeia/ui';
import { TenantNameForm } from '@/components/painel/tenant-name-form';
import { LIMIT_LABELS } from '@/components/painel/labels';
import { canManageTenant, getTenantSettings, requireTenantSession } from '@/lib/analytics';
import { formatPrice } from '@/lib/format';
import { getBillingOverview } from '@/lib/subscription';

export const metadata: Metadata = { title: 'Configurações' };

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

/**
 * Configurações (Fase 4): perfil do usuário, empresa (nome editável com
 * permissão revalidada no servidor) e plano real do banco. Papéis sem
 * permissão veem o campo travado com aviso — a action também bloqueia.
 */
export default async function ConfiguracoesPage() {
  const user = await requireTenantSession();
  const settings = await getTenantSettings(user.tenant.id);
  const overview = await getBillingOverview(user.tenant.id);
  const canEdit = canManageTenant(user.tenant.role);

  const limits = Object.entries(user.tenant.plan.limits)
    .filter(([key]) => LIMIT_LABELS[key] !== undefined)
    .map(([key, value]) => ({ label: LIMIT_LABELS[key], value }));

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Configurações</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Gerencie seu perfil, sua empresa e seu plano.
        </p>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card id="perfil" className="border-border/60 bg-card/60">
          <CardHeader>
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <UserRound className="size-5" aria-hidden="true" />
            </span>
            <CardTitle className="text-lg">Meu perfil</CardTitle>
            <CardDescription>Dados da sua conta de acesso ao painel.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="flex items-center justify-between gap-4 border-b border-border/50 pb-2">
              <span className="text-muted-foreground">Nome</span>
              <span className="font-medium">{user.name}</span>
            </p>
            <p className="flex items-center justify-between gap-4 border-b border-border/50 pb-2">
              <span className="text-muted-foreground">E-mail</span>
              <span className="font-medium">{user.email}</span>
            </p>
            <p className="flex items-center justify-between gap-4">
              <span className="text-muted-foreground">Papel na empresa</span>
              <Badge>{user.tenant.role}</Badge>
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/60 bg-card/60">
          <CardHeader>
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <Building2 className="size-5" aria-hidden="true" />
            </span>
            <CardTitle className="text-lg">Empresa</CardTitle>
            <CardDescription>
              Identificação da sua empresa (usada no painel e no atendimento).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {settings ? (
              <TenantNameForm initialName={settings.name} />
            ) : (
              <p className="text-sm text-muted-foreground">Dados da empresa indisponíveis.</p>
            )}
            {!canEdit && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Lock className="size-3.5" aria-hidden="true" />
                Apenas Dono, Admin e Gerente podem alterar a empresa.
              </p>
            )}
            {settings && (
              <p className="text-xs text-muted-foreground">
                Endereço público: {settings.slug}.atendeia.com.br
              </p>
            )}
          </CardContent>
        </Card>

        <Card className="border-primary/30 bg-card/60 shadow-[0_0_40px_-18px_var(--color-primary)] lg:col-span-2">
          <CardHeader>
            <div className="flex w-full flex-wrap items-center justify-between gap-4">
              <CardTitle className="text-lg">Plano {user.tenant.plan.name}</CardTitle>
              <span className="text-2xl font-bold tracking-tight">
                {formatPrice(user.tenant.plan.priceCents)}
                <span className="text-sm font-normal text-muted-foreground"> /mês</span>
              </span>
            </div>
            <CardDescription>Limites do seu plano atual.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
            {limits.map(({ label, value }) => (
              <span
                key={label}
                className="flex items-center justify-between gap-4 border-b border-white/5 pb-2"
              >
                {label}
                <strong className="font-semibold text-foreground">
                  {value.toLocaleString('pt-BR')}
                </strong>
              </span>
            ))}
            <p className="text-xs text-muted-foreground sm:col-span-2">
              {overview?.subscription?.status === 'ACTIVE'
                ? overview.subscription.currentPeriodEnd
                  ? `Assinatura ativa até ${formatDate(overview.subscription.currentPeriodEnd)}.`
                  : 'Assinatura ativa.'
                : overview?.subscription?.status === 'PAST_DUE'
                  ? 'Pagamento pendente — seu acesso continua ativo enquanto a cobrança é reenviada.'
                  : 'Sua conta ainda não tem um plano assinado.'}{' '}
              <Link
                href="/painel#planos"
                className="text-primary underline-offset-4 hover:underline"
              >
                Gerenciar planos
              </Link>
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
