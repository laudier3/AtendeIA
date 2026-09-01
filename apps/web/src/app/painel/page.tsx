import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@atendeia/ui';
import { Building2, LogOut, MessageCircle, UserRound } from 'lucide-react';
import { logoutAction } from '@/app/actions/auth';
import { BackgroundFx } from '@/components/shared/background-fx';
import { getCurrentUser } from '@/lib/auth';
import { formatPrice } from '@/lib/format';

export const metadata: Metadata = { title: 'Painel — AtendeIA' };
export const dynamic = 'force-dynamic';

const LIMIT_LABELS: Record<string, string> = {
  users: 'Usuários',
  whatsappNumbers: 'Números de WhatsApp',
  professionals: 'Profissionais',
  messagesPerMonth: 'Mensagens por mês',
  campaignsPerMonth: 'Campanhas por mês',
};

/**
 * Painel mínimo real: empresa, plano e usuário vêm do banco via sessão
 * validada. O proxy dá o redirect otimista; a verificação segura é aqui.
 */
export default async function PainelPage() {
  const current = await getCurrentUser();
  if (!current) redirect('/entrar');

  const limits = Object.entries(current.tenant.plan.limits)
    .filter(([key]) => LIMIT_LABELS[key] !== undefined)
    .map(([key, value]) => ({ label: LIMIT_LABELS[key], value }));

  return (
    <main className="relative min-h-dvh">
      <BackgroundFx />

      {/* Topo: marca + usuário + sair */}
      <header className="border-b border-white/5 bg-background/60 backdrop-blur-xl">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
          <span className="flex items-center gap-2.5" aria-label="AtendeIA">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-md shadow-primary/30">
              <MessageCircle className="size-4" aria-hidden="true" />
            </span>
            <span className="font-semibold tracking-tight">
              Atende<span className="text-primary">IA</span>
            </span>
          </span>

          <form action={logoutAction}>
            <Button type="submit" variant="outline" className="border-white/15 hover:border-primary/40 hover:bg-primary/5 hover:text-primary">
              <LogOut data-icon="inline-start" aria-hidden="true" />
              Sair
            </Button>
          </form>
        </div>
      </header>

      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
        <p className="text-sm text-muted-foreground">Bem-vindo de volta</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight">Olá, {current.name} 👋</h1>

        <div className="mt-8 grid gap-4 md:grid-cols-2">
          <Card className="border-white/8 bg-card/60">
            <CardHeader>
              <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
                <Building2 className="size-5" aria-hidden="true" />
              </span>
              <CardTitle className="text-lg">Sua empresa</CardTitle>
              <CardDescription>
                {current.tenant.name}
                <span className="mt-1 block text-xs text-muted-foreground">
                  {current.tenant.slug}.atendeia.com.br
                </span>
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Badge>{current.tenant.role === 'OWNER' ? 'Dono (OWNER)' : current.tenant.role}</Badge>
            </CardContent>
          </Card>

          <Card className="border-white/8 bg-card/60">
            <CardHeader>
              <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
                <UserRound className="size-5" aria-hidden="true" />
              </span>
              <CardTitle className="text-lg">Sua conta</CardTitle>
              <CardDescription>{current.email}</CardDescription>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">
              Usuário criado com acesso de dono da empresa.
            </CardContent>
          </Card>

          <Card className="border-primary/30 bg-card/60 shadow-[0_0_40px_-18px_var(--color-primary)] md:col-span-2">
            <CardHeader>
              <div className="flex w-full items-center justify-between gap-4">
                <CardTitle className="text-lg">Plano {current.tenant.plan.name}</CardTitle>
                <span className="text-2xl font-bold tracking-tight">
                  {formatPrice(current.tenant.plan.priceCents)}
                  <span className="text-sm font-normal text-muted-foreground"> /mês</span>
                </span>
              </div>
            </CardHeader>
            <CardContent className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
              {limits.map(({ label, value }) => (
                <span key={label} className="flex items-center justify-between gap-4 border-b border-white/5 pb-2">
                  {label}
                  <strong className="font-semibold text-foreground">
                    {value.toLocaleString('pt-BR')}
                  </strong>
                </span>
              ))}
              <p className="text-xs text-muted-foreground sm:col-span-2">
                Pagamento e gestão da assinatura chegam na próxima fase — seu cadastro e painel
                já são 100% reais.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>
    </main>
  );
}
