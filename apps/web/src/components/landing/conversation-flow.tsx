import type { LucideIcon } from 'lucide-react';
import { CalendarCheck, Check, MessageCircle, Sparkles, Target, TrendingUp } from 'lucide-react';
import {
  ChatBubble,
  ChatHeader,
  ChatInput,
  ChatShell,
  ChatTimestamp,
  QuickReplies,
  StatusChip,
  TypingDots,
} from './chat';
import { SectionHeading } from './section-heading';

const STEPS: { icon: LucideIcon; title: string; description: string }[] = [
  {
    icon: MessageCircle,
    title: 'Cliente chama no WhatsApp',
    description:
      'A conversa começa onde o cliente já está — sem baixar nada, sem trocar de número.',
  },
  {
    icon: Sparkles,
    title: 'A IA atende na hora',
    description: 'Entende a intenção e responde em segundos, com a voz e o tom da sua marca.',
  },
  {
    icon: CalendarCheck,
    title: 'Atendimento completo',
    description: 'Agenda, confirma, tira dúvidas e transfere para um humano quando é preciso.',
  },
  {
    icon: Target,
    title: 'Lead qualificado',
    description:
      'A IA identifica o interesse real e organiza o contato no CRM, com todo o histórico.',
  },
  {
    icon: TrendingUp,
    title: 'Venda fechada',
    description: 'Sua equipe recebe o lead pronto e converte com muito mais agilidade.',
  },
];

/** Chat ilustrativo mostrando o fluxo completo em ação. */
function FlowChat() {
  return (
    <div className="relative mx-auto w-full max-w-md overflow-hidden">
      <div
        aria-hidden="true"
        className="absolute -inset-6 animate-glow-pulse rounded-[2rem] bg-primary/15 blur-3xl"
      />
      <ChatShell className="relative rounded-2xl shadow-2xl shadow-black/50">
        <ChatHeader initials="CV" name="Clínica Vida" />
        <div className="flex min-h-100 flex-col gap-2 px-3 py-3">
          <ChatTimestamp>Hoje</ChatTimestamp>
          <ChatBubble variant="in" delay="0.05s">
            Oi! Quero marcar uma avaliação 🙌
          </ChatBubble>
          <ChatBubble variant="ai" delay="0.15s">
            Olá, Marina! 👋 Claro. Qual dia funciona melhor pra você?
          </ChatBubble>
          <QuickReplies options={['Hoje', 'Amanhã', 'Outra data']} delay="0.25s" />
          <ChatBubble variant="in" delay="0.4s">
            Amanhã às 10h?
          </ChatBubble>
          <ChatBubble variant="ai" delay="0.5s">
            Perfeito! Confirmei amanhã às 10h com a Dra. Paula. Te mando um lembrete 😉
            <span className="mt-1.5 block">
              <StatusChip
                icon={<CalendarCheck className="size-3" aria-hidden="true" />}
                label="Agendado no calendário"
              />
            </span>
          </ChatBubble>
          <ChatBubble variant="ai" delay="0.65s">
            Aproveitando: quer <strong>10% de desconto</strong> na primeira avaliação? 🎉
          </ChatBubble>
          <QuickReplies options={['Quero!', 'Agora não']} delay="0.75s" />
          <ChatBubble variant="in" delay="0.9s">
            Quero!
          </ChatBubble>
          <ChatBubble variant="ai" delay="1s">
            Desconto aplicado! 🎊
            <span className="mt-1.5 block">
              <StatusChip
                icon={<Check className="size-3" aria-hidden="true" />}
                label="Lead qualificado → CRM"
              />
            </span>
          </ChatBubble>
          <TypingDots />
        </div>
        <ChatInput />
      </ChatShell>
    </div>
  );
}

/** Seção "Como funciona": etapas do fluxo + conversa ilustrativa. */
export function ConversationFlow() {
  return (
    <section id="como-funciona" className="scroll-mt-24">
      <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28">
        <SectionHeading
          badge="Como funciona"
          title="Da primeira mensagem à venda"
          description="Um fluxo contínuo: o cliente conversa, a IA atende e sua equipe fecha o negócio."
        />

        <p className="mt-8 text-center text-xs text-muted-foreground">
          Exemplo ilustrativo — a conversa abaixo é fictícia, só para mostrar o fluxo.
        </p>

        <div className="mt-6 grid items-center gap-12 lg:grid-cols-2 lg:gap-16">
          {/* Etapas */}
          <ol className="space-y-8">
            {STEPS.map((step, index) => (
              <li key={step.title} className="relative pl-14">
                {index < STEPS.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className="absolute left-4 top-10 h-[calc(100%+0.5rem)] w-px bg-gradient-to-b from-primary/40 to-transparent"
                  />
                ) : null}
                <span className="absolute left-0 top-0 flex size-8 items-center justify-center rounded-full border border-primary/30 bg-primary/10 text-primary shadow-[0_0_16px_-4px_var(--color-primary)]">
                  <step.icon className="size-4" aria-hidden="true" />
                </span>
                <h3 className="font-semibold text-foreground">
                  <span className="mr-2 text-xs font-medium text-primary">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  {step.title}
                </h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  {step.description}
                </p>
              </li>
            ))}
          </ol>

          {/* Conversa ilustrativa */}
          <FlowChat />
        </div>
      </div>
    </section>
  );
}
