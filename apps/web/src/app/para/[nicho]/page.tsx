import type { Metadata } from 'next';
import Link from 'next/link';
import { Check, MessageCircle, Sparkles } from 'lucide-react';

import { Header } from '@/components/landing/header';
import { Footer } from '@/components/landing/footer';
import { BackgroundFx } from '@/components/shared/background-fx';
import { SupportChatWidget } from '@/components/shared/support-chat-widget';
import { listSupportFaqItems } from '@/lib/support-faq';

export const dynamic = 'force-dynamic';

/** Conteúdo por nicho — só promete o que o produto FAZ hoje (IA no
 * WhatsApp, agenda com link público, lembretes, catálogo/loja pública,
 * CRM e campanhas). Nada de Pix/carrinho: não está entregue ainda. */
const NICHOS = {
  clinicas: {
    slug: 'clinicas',
    title: 'Clínicas e estética',
    heading: 'Sua clínica atendendo pelo WhatsApp, mesmo fora do horário',
    subtitle:
      'A IA responde dúvidas, mostra valores reais do catálogo, agenda consultas e envia lembretes — enquanto sua equipe cuida de quem está na cadeira.',
    benefits: [
      'Agenda online com link público e QR Code para bio do Instagram e Google',
      'Lembretes automáticos pelo WhatsApp (véspera e 2h antes, configuráveis)',
      'Cliente remarca e cancela sozinho pelo link seguro',
      'IA responde preços do SEU catálogo e encaminha conversa para humano quando preciso',
      'Lista de espera avisa quando um horário é cancelado',
    ],
    flow: [
      'A paciente escreve no WhatsApp da clínica',
      'A IA responde na hora, mostra valores e horários reais',
      'Agenda confirmada com lembretes automáticos',
      'Sua equipe acompanha tudo no painel',
    ],
  },
  saloes: {
    slug: 'saloes',
    title: 'Salões e barbearias',
    heading: 'Agenda cheia sem ninguém parado no celular',
    subtitle:
      'A IA agenda cortes, colorações e procedimentos pelo WhatsApp, confirma e lembra cada cliente — a recepção só olha a agenda.',
    benefits: [
      'Agenda por profissional, com grade de cada um',
      'Link público de agendamento para bio do Instagram',
      'Lembretes automáticos que reduzem falta',
      'Cliente remarca e cancela sozinho',
      'Catálogo com preços que a IA responde sem errar',
    ],
    flow: [
      'A cliente chama no WhatsApp do salão',
      'A IA mostra horários do profissional escolhido',
      'Agendado com lembrete automático',
      'Sua agenda atualiza na hora no painel',
    ],
  },
  'pet-shops': {
    slug: 'pet-shops',
    title: 'Pet shops e veterinárias',
    heading: 'Banho, tosa e consulta agendados sem ligação',
    subtitle:
      'A IA agenda banho, tosa e consultas pelo WhatsApp, lembra os tutores e ainda mostra os produtos da sua loja.',
    benefits: [
      'Agenda para banho, tosa e consultas com link público',
      'Lembretes automáticos para os tutores',
      'Loja pública com foto, preço e botão de pedir pelo WhatsApp',
      'Lista de espera quando o dia está cheio',
      'CRM com etiquetas e campanhas de reativação',
    ],
    flow: [
      'O tutor chama no WhatsApp',
      'A IA agenda o banho/tosa e mostra produtos',
      'Lembrete automático antes do horário',
      'Você acompanha agenda e pedidos no painel',
    ],
  },
  lojas: {
    slug: 'lojas',
    title: 'Lojas e e-commerce',
    heading: 'Venda pelo WhatsApp com catálogo de verdade',
    subtitle:
      'Sua loja pública com foto, preço, promoção e estoque — o cliente toca em "Pedir pelo WhatsApp" e o pedido nasce na conversa com a IA.',
    benefits: [
      'Loja pública mobile-first com foto, promoção e estoque',
      'Botão "Pedir pelo WhatsApp" em cada produto',
      'IA responde preço, promoção e disponibilidade do catálogo',
      'CRM com segmentos e campanhas de reativação',
      'Link da loja para bio do Instagram',
    ],
    flow: [
      'O cliente abre o link da sua loja no celular',
      'Escolhe o produto e toca em "Pedir pelo WhatsApp"',
      'A IA fecha o pedido na conversa',
      'Você acompanha contatos e conversas no painel',
    ],
  },
} as const;

export type NicheSlug = keyof typeof NICHOS;

export function generateStaticParams() {
  return Object.values(NICHOS).map((nicho) => ({ nicho: nicho.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ nicho: string }>;
}): Promise<Metadata> {
  const { nicho } = await params;
  const content = NICHOS[nicho as NicheSlug];
  if (!content) return { title: 'smartatende' };
  return {
    title: `${content.title} — smartatende`,
    description: content.subtitle,
  };
}

export default async function NichePage({ params }: { params: Promise<{ nicho: string }> }) {
  const { nicho } = await params;
  const content = NICHOS[nicho as NicheSlug];
  if (!content) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background">
        <p className="text-muted-foreground">Página não encontrada.</p>
      </main>
    );
  }
  const supportFaq = await listSupportFaqItems();

  return (
    <>
      <BackgroundFx />
      <Header />
      <main className="flex-1">
        <section className="mx-auto max-w-7xl px-4 pb-16 pt-14 sm:px-6 sm:pt-20">
          <div className="mx-auto max-w-3xl text-center">
            <span className="inline-flex h-8 items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-4 text-xs font-medium text-primary">
              <Sparkles className="size-3.5" aria-hidden="true" />
              {content.title}
            </span>
            <h1 className="mt-5 text-3xl font-bold tracking-tight text-balance sm:text-4xl xl:text-5xl">
              {content.heading}
            </h1>
            <p className="mt-4 text-lg text-pretty text-muted-foreground">{content.subtitle}</p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
              <Link
                href="/registrar"
                className="inline-flex h-12 items-center gap-2 rounded-lg bg-primary px-7 text-base font-semibold text-primary-foreground shadow-md shadow-primary/30"
              >
                <MessageCircle className="size-4" aria-hidden="true" />
                Testar grátis por 7 dias
              </Link>
              <Link
                href="/#como-funciona"
                className="inline-flex h-12 items-center rounded-lg border border-border px-7 text-base font-medium hover:border-primary/40 hover:bg-primary/5 hover:text-primary"
              >
                Ver como funciona
              </Link>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              Teste de 7 dias com cartão (sem cobrança imediata) — cancele quando quiser.
            </p>
          </div>

          <div className="mx-auto mt-14 grid max-w-4xl gap-4 sm:grid-cols-2">
            <section className="rounded-2xl border border-border/60 bg-card/60 p-6">
              <h2 className="text-base font-semibold tracking-tight">O que funciona hoje</h2>
              <ul className="mt-4 space-y-2.5">
                {content.benefits.map((benefit) => (
                  <li
                    key={benefit}
                    className="flex items-start gap-2 text-sm text-muted-foreground"
                  >
                    <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                    {benefit}
                  </li>
                ))}
              </ul>
            </section>
            <section className="rounded-2xl border border-border/60 bg-card/60 p-6">
              <h2 className="text-base font-semibold tracking-tight">Como funciona</h2>
              <ol className="mt-4 space-y-3">
                {content.flow.map((step, index) => (
                  <li key={step} className="flex items-start gap-3 text-sm text-muted-foreground">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary">
                      {index + 1}
                    </span>
                    {step}
                  </li>
                ))}
              </ol>
            </section>
          </div>

          <div className="mx-auto mt-12 max-w-4xl text-center">
            <Link
              href="/registrar"
              className="inline-flex h-12 items-center rounded-lg bg-primary px-8 text-base font-semibold text-primary-foreground shadow-md shadow-primary/30"
            >
              Criar minha conta
            </Link>
            <p className="mt-3 text-xs text-muted-foreground">
              Planos a partir de R$ 49/mês · o custo das mensagens do WhatsApp é cobrado pela Meta à
              parte.
            </p>
          </div>
        </section>
      </main>
      <Footer />
      <SupportChatWidget
        faq={supportFaq.map((item) => ({ id: item.id, question: item.question }))}
      />
    </>
  );
}
