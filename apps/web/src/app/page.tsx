import { prisma } from '@smartatende/database';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@smartatende/ui';
import { ArrowRight, Check, LayoutDashboard, MessageCircle, Sparkles } from 'lucide-react';
import { Header } from '@/components/landing/header';
import { PhoneMockup } from '@/components/landing/phone-mockup';
import { Features } from '@/components/landing/features';
import { DashboardDemo } from '@/components/landing/dashboard-demo';
import { ConversationFlow } from '@/components/landing/conversation-flow';
import { Footer } from '@/components/landing/footer';
import { SectionHeading } from '@/components/landing/section-heading';
import { BackgroundFx } from '@/components/shared/background-fx';
import { SupportChatWidget } from '@/components/shared/support-chat-widget';
import { formatPrice } from '@/lib/format';
import { listSupportFaqItems } from '@/lib/support-faq';

/**
 * Landing — toda em pt-BR.
 * Os planos vêm do banco (nunca hardcode no frontend — spec §40).
 * `force-dynamic` evita query de banco no build (prerender).
 */
export const dynamic = 'force-dynamic';

const HERO_BENEFITS = [
  'Respostas em segundos',
  'Sem trocar de número',
  'LGPD desde o início',
] as const;

function limitLabel(limits: unknown, key: string, label: string): string {
  const value =
    typeof limits === 'object' && limits !== null
      ? (limits as Record<string, unknown>)[key]
      : undefined;
  const n = typeof value === 'number' ? value : undefined;
  return n === undefined ? '' : `${label}: ${n.toLocaleString('pt-BR')}`;
}

export default async function Home() {
  // Só planos ATIVOS — desativado no admin sai da landing na hora.
  // A FAQ do suporte alimenta os chips do chat da home (a mesma tabela do
  // painel; visitantes conversam com a IA sem login — rate limit por IP).
  const [plans, supportFaq] = await Promise.all([
    prisma.plan.findMany({
      where: { active: true },
      orderBy: { priceCents: 'asc' },
    }),
    listSupportFaqItems(),
  ]);

  return (
    <>
      <BackgroundFx />
      <Header />

      <main className="flex-1">
        {/* Hero */}
        <section className="relative overflow-hidden">
          <div className="mx-auto grid max-w-7xl items-center gap-16 px-4 pb-20 pt-14 sm:px-6 sm:pt-20 lg:grid-cols-2 lg:gap-8">
            <div className="flex flex-col items-start gap-6">
              <span className="inline-flex h-8 items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-4 text-xs font-medium text-primary shadow-[0_0_24px_-8px_var(--color-primary)]">
                <span className="relative flex size-2" aria-hidden="true">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60" />
                  <span className="relative inline-flex size-2 rounded-full bg-primary" />
                </span>
                <Sparkles className="size-3.5" aria-hidden="true" />
                Solução de IA para WhatsApp
              </span>

              <h1 className="max-w-xl text-4xl font-bold tracking-tight text-balance sm:text-5xl xl:text-6xl">
                Seu atendimento no <span className="text-primary dark:text-glow">WhatsApp</span>, 24
                horas por dia, com <span className="text-primary dark:text-glow">IA</span>
              </h1>

              <p className="max-w-lg text-lg text-pretty text-muted-foreground">
                smartatende responde, agenda e qualifica clientes direto no WhatsApp — enquanto sua
                equipe cuida do que realmente importa.
              </p>

              <div className="flex flex-wrap items-center gap-4">
                <Button size="lg" className="h-12 px-7 text-base" render={<a href="/registrar" />}>
                  Começar agora
                  <ArrowRight data-icon="inline-end" aria-hidden="true" />
                </Button>
                <Button
                  size="lg"
                  variant="outline"
                  className="h-12 px-7 text-base hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
                  render={<a href="#demonstracao" />}
                >
                  <LayoutDashboard data-icon="inline-start" aria-hidden="true" />
                  Ver como funciona
                </Button>
              </div>

              <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
                {HERO_BENEFITS.map((benefit) => (
                  <li key={benefit} className="flex items-center gap-1.5">
                    <Check className="size-4 text-primary" aria-hidden="true" />
                    {benefit}
                  </li>
                ))}
              </ul>
            </div>

            <PhoneMockup />
          </div>
        </section>

        <Features />
        <DashboardDemo />
        <ConversationFlow />

        {/* Planos (dados reais do banco) */}
        <section id="planos" className="scroll-mt-24">
          <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28">
            <SectionHeading
              badge="Planos"
              title="Planos"
              description="Comece pelo plano que cabe no seu momento e cresça com a sua agenda."
            />
            <div className="mt-14 grid gap-6 md:grid-cols-3">
              {plans.map((plan) => (
                <Card
                  key={plan.id}
                  className={
                    plan.code === 'PRO'
                      ? 'border-primary/50 shadow-[0_0_50px_-16px_var(--color-primary)]'
                      : 'border-border/60 bg-card/60'
                  }
                >
                  <CardHeader>
                    <div className="flex w-full items-center justify-between">
                      <CardTitle className="text-lg">{plan.name}</CardTitle>
                      {plan.code === 'PRO' ? <Badge>Mais popular</Badge> : null}
                    </div>
                    <CardDescription>
                      <span className="mt-2 block text-3xl font-bold tracking-tight text-foreground">
                        {formatPrice(plan.priceCents)}
                      </span>
                      <span className="text-sm"> /mês</span>
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
                    <span>{limitLabel(plan.limits, 'users', 'usuários')}</span>
                    <span>{limitLabel(plan.limits, 'professionals', 'profissionais')}</span>
                    <span>{limitLabel(plan.limits, 'messagesPerMonth', 'mensagens/mês')}</span>
                    <span>{limitLabel(plan.limits, 'whatsappNumbers', 'números de WhatsApp')}</span>
                    <span>{limitLabel(plan.limits, 'campaignsPerMonth', 'campanhas/mês')}</span>
                    <span className="border-t border-border/60 pt-2 text-xs">
                      Inclui: IA no WhatsApp, agenda online com link público, CRM, catálogo e loja
                      pública — o pedido nasce na conversa do WhatsApp.
                    </span>
                    <Button
                      variant={plan.code === 'PRO' ? 'default' : 'outline'}
                      className="mt-3 w-full"
                      render={<a href={`/registrar?plano=${plan.code}`} />}
                    >
                      Escolher {plan.name}
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
            <div className="mt-8 space-y-2 text-center text-sm text-muted-foreground">
              <p>
                Teste grátis de <strong className="text-foreground">7 dias</strong>: você cadastra o
                cartão no checkout (sem cobrança imediata) e a primeira mensalidade só é cobrada
                após o teste — cancele quando quiser dentro dos 7 dias.
              </p>
              <p>
                O custo das mensagens do WhatsApp (Meta) não está incluso: a Meta cobra por conversa
                iniciada conforme a tabela oficial dela.
              </p>
            </div>
          </div>
        </section>

        {/* CTA final */}
        <section className="scroll-mt-24">
          <div className="mx-auto max-w-7xl px-4 pb-24 sm:px-6">
            <div className="relative overflow-hidden rounded-3xl border border-primary/20 bg-gradient-to-b from-primary/12 to-transparent px-6 py-16 text-center sm:py-20">
              <div
                aria-hidden="true"
                className="absolute left-1/2 top-0 h-64 w-150 -translate-x-1/2 -translate-y-1/2 animate-glow-pulse rounded-full bg-primary/20 blur-[100px]"
              />
              <div className="relative mx-auto flex max-w-2xl flex-col items-center gap-5">
                <h2 className="text-3xl font-bold tracking-tight text-balance sm:text-4xl">
                  Pronto para automatizar seu{' '}
                  <span className="text-primary dark:text-glow">atendimento</span>?
                </h2>
                <p className="text-pretty text-muted-foreground sm:text-lg">
                  Planos para todos os tamanhos de equipe, com multiempresa e LGPD desde o início.
                  Comece pela fundação e cresça com a sua agenda.
                </p>
                <Button size="lg" className="h-12 px-8 text-base" render={<a href="/registrar" />}>
                  <MessageCircle data-icon="inline-start" aria-hidden="true" />
                  Começar agora
                </Button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <Footer />

      {/* Chat de suporte do SaaS — na home os visitantes também tiram
          dúvidas com a IA (FAQ oficial, sem adivinhações). */}
      <SupportChatWidget
        faq={supportFaq.map((item) => ({ id: item.id, question: item.question }))}
      />
    </>
  );
}
