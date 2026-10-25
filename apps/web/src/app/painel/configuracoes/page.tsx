import type { Metadata } from 'next';
import Link from 'next/link';
import { Building2, Lock, Settings2, Sparkles, UserRound } from 'lucide-react';

import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@smartatende/ui';
import { Banner } from '@/components/auth/fields';
import { OpenCompanySetupButton } from '@/components/painel/company-setup/open-company-setup-button';
import { ProfileForm } from '@/components/painel/profile-form';
import { SubscriptionCancelControl } from '@/components/painel/subscription-cancel-control';
import { TenantNameForm } from '@/components/painel/tenant-name-form';
import { TenantWhatsAppForm } from '@/components/painel/tenant-whatsapp-form';
import { LIMIT_LABELS } from '@/components/painel/labels';
import { canManageTenant, getTenantSettings, requireTenantSession } from '@/lib/analytics';
import { formatPrice } from '@/lib/format';
import { googleOAuthCredentials } from '@/lib/auth/google';
import { getProfileView } from '@/lib/profile-core';
import { getBillingOverview, ACTIVE_SUBSCRIPTION_STATUSES } from '@/lib/subscription';
import {
  getEffectiveCompanyConfigStatus,
  type CompanyConfigStatusKey,
} from '@/lib/company-config-core';

export const metadata: Metadata = { title: 'Configurações' };

/**
 * Desfecho da VINCULAÇÃO com Google (?google=<motivo> no redirect do
 * callback, mode 'link') — textos FIXOS por código, nunca echo de erro.
 */
const GOOGLE_LINK_TEXTS: Record<
  string,
  { tone: 'success' | 'destructive' | 'info'; text: string }
> = {
  vinculado: {
    tone: 'success',
    text: 'Conta Google vinculada! Agora você pode entrar com um clique.',
  },
  'ja-vinculado': {
    tone: 'info',
    text: 'Esta conta Google já está vinculada a outra conta. Nada foi alterado.',
  },
  negado: { tone: 'info', text: 'Autorização com o Google cancelada. Nada foi alterado.' },
  estado: { tone: 'destructive', text: 'Não foi possível validar a solicitação. Tente novamente.' },
  codigo: {
    tone: 'destructive',
    text: 'A autorização com o Google expirou. Tente vincular novamente.',
  },
  rede: {
    tone: 'destructive',
    text: 'Não foi possível falar com o Google agora. Tente em instantes.',
  },
  config: { tone: 'destructive', text: 'O login com Google não está configurado neste servidor.' },
  interno: {
    tone: 'destructive',
    text: 'Algo deu errado ao vincular o Google. Tente novamente em instantes.',
  },
  'email-nao-verificado': {
    tone: 'destructive',
    text: 'Sua conta Google não tem um e-mail confirmado.',
  },
  limite: {
    tone: 'destructive',
    text: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.',
  },
};

const COMPANY_SETUP_STATUS: Record<
  CompanyConfigStatusKey,
  { label: string; variant: 'default' | 'outline' | 'secondary'; description: string }
> = {
  NOT_CONFIGURED: {
    label: 'Não configurada',
    variant: 'default',
    description:
      'Sua empresa ainda não passou pela configuração guiada — a IA não conhece o segmento nem o contato da empresa.',
  },
  INCOMPLETE: {
    label: 'Incompleta',
    variant: 'outline',
    description:
      'Faltam dados obrigatórios para a IA atender com qualidade. O assistente reabre de 5 em 5 minutos até concluir.',
  },
  COMPLETE: {
    label: 'Completa',
    variant: 'secondary',
    description:
      'Identidade, IA, catálogo, agenda e FAQ validados — a IA já usa esses dados no atendimento.',
  },
};

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

/**
 * Configurações (Fase 4): perfil do usuário editável (server actions
 * com sessão — o id editado é sempre o do usuário logado), empresa
 * (nome editável com permissão revalidada no servidor) e plano real do
 * banco. Papéis sem permissão veem o campo travado com aviso — a action
 * também bloqueia.
 */
export default async function ConfiguracoesPage({
  searchParams,
}: {
  searchParams: Promise<{ google?: string }>;
}) {
  const user = await requireTenantSession();
  const settings = await getTenantSettings(user.tenant.id);
  const overview = await getBillingOverview(user.tenant.id);
  const profile = await getProfileView(user.id);
  const canEdit = canManageTenant(user.tenant.role);
  // Status da configuração obrigatória (efetivo, calculado no SERVIDOR).
  const companySetupStatus = canEdit ? await getEffectiveCompanyConfigStatus(user.tenant.id) : null;

  const params = await searchParams;
  const googleBanner = params.google ? GOOGLE_LINK_TEXTS[params.google] : undefined;
  // Vínculo Google só com as DUAS credenciais (mesma regra do login).
  const googleAvailable = googleOAuthCredentials() !== null;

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

      {googleBanner ? <Banner tone={googleBanner.tone}>{googleBanner.text}</Banner> : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card id="perfil" className="border-border/60 bg-card/60 lg:col-span-2">
          <CardHeader>
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <UserRound className="size-5" aria-hidden="true" />
            </span>
            <CardTitle className="text-lg">Meu perfil</CardTitle>
            <CardDescription>
              Seus dados pessoais e sua foto de perfil. Só você (com sua sessão) pode alterá-los.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {profile ? (
              <ProfileForm
                profile={profile}
                role={user.tenant.role}
                googleAvailable={googleAvailable}
              />
            ) : (
              <p className="text-sm text-muted-foreground">Dados do perfil indisponíveis.</p>
            )}
          </CardContent>
        </Card>

        {canEdit && companySetupStatus && (
          <Card className="border-border/60 bg-card/60 lg:col-span-2">
            <CardHeader>
              <div className="flex w-full flex-wrap items-center justify-between gap-3">
                <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
                  <Settings2 className="size-5" aria-hidden="true" />
                </span>
                <Badge variant={COMPANY_SETUP_STATUS[companySetupStatus].variant}>
                  {COMPANY_SETUP_STATUS[companySetupStatus].label}
                </Badge>
              </div>
              <CardTitle className="text-lg">Configuração da empresa</CardTitle>
              <CardDescription>
                {COMPANY_SETUP_STATUS[companySetupStatus].description}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              <OpenCompanySetupButton />
              <Link
                href="/painel/configuracoes/empresa"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <Sparkles className="size-4" aria-hidden="true" />
                Identidade e dados da empresa
              </Link>
            </CardContent>
          </Card>
        )}

        <Card className="border-border/60 bg-card/60 lg:col-span-2">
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
              <>
                <TenantNameForm initialName={settings.name} />
                <div className="border-t border-border/50 pt-4">
                  <TenantWhatsAppForm initialWhatsAppNumber={settings.whatsappNumber} />
                </div>
                <div className="border-t border-border/50 pt-4">
                  <Link
                    href="/painel/configuracoes/empresa"
                    className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <Sparkles className="size-4" aria-hidden="true" />
                    Dados da empresa para a IA
                  </Link>
                </div>
              </>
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
                Endereço público: {settings.slug}.smartatende.com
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
                className="flex items-center justify-between gap-4 border-b border-border pb-2"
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
                : overview?.subscription?.status === 'TRIALING'
                  ? overview.subscription.trialEndsAt
                    ? `Teste grátis ativo até ${formatDate(overview.subscription.trialEndsAt)}.`
                    : 'Teste grátis ativo.'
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
            {canEdit &&
            overview?.subscription &&
            ACTIVE_SUBSCRIPTION_STATUSES.includes(overview.subscription.status) ? (
              <SubscriptionCancelControl subscription={overview.subscription} />
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
