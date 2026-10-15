import type { LucideIcon } from 'lucide-react';
import { BatteryFull, CalendarCheck, Check, MessageCircle, Signal, Wifi, Zap } from 'lucide-react';
import { cn } from '@smartatende/ui';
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

/** Chip flutuante com brilho ao redor do celular. */
function FloatingChip({
  icon: Icon,
  label,
  className,
}: {
  icon: LucideIcon;
  label: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'absolute z-10 flex animate-float-slow items-center gap-2 rounded-xl border border-white/10 bg-[oklch(0.2_0.03_258/0.85)] px-3 py-2 text-xs font-medium text-foreground shadow-xl shadow-black/40 backdrop-blur-xl',
        className,
      )}
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
        <Icon className="size-3.5" aria-hidden="true" />
      </span>
      {label}
    </div>
  );
}

/** Mockup de celular com uma conversa de WhatsApp atendida pela IA.
 *  O container leva `dark` para o mockup ficar sempre escuro (screenshot
 *  do produto) — os chips flutuantes usam text-foreground sobre navy. */
export function PhoneMockup() {
  return (
    <div className="dark relative mx-auto w-full max-w-95">
      {/* Glows verdes ao redor do aparelho */}
      <div
        aria-hidden="true"
        className="absolute -inset-x-10 -top-10 bottom-0 animate-glow-pulse rounded-full bg-primary/20 blur-[100px]"
      />
      <div
        aria-hidden="true"
        className="absolute -right-16 top-1/4 h-64 w-64 rounded-full bg-emerald-400/10 blur-[90px]"
      />

      {/* Aparelho */}
      <div className="relative animate-float rounded-[3rem] border border-white/10 bg-[#0a0f1e] p-2.5 shadow-[0_40px_80px_-20px_rgba(0,0,0,0.8),0_0_70px_-18px_var(--color-primary)]">
        <div className="relative overflow-hidden rounded-[2.4rem] bg-[#0a141a]">
          {/* Notch */}
          <div
            aria-hidden="true"
            className="absolute left-1/2 top-2 z-20 h-5.5 w-28 -translate-x-1/2 rounded-full bg-black"
          />

          {/* Barra de status */}
          <div className="flex items-center justify-between px-6 pb-1 pt-2.5 text-[10px] font-medium text-white/80">
            <span>09:41</span>
            <span className="flex items-center gap-1" aria-hidden="true">
              <Signal className="size-3" />
              <Wifi className="size-3" />
              <BatteryFull className="size-3.5" />
            </span>
          </div>

          <ChatShell className="border-0">
            {/* Cabeçalho da conversa */}
            <ChatHeader initials="CV" name="Clínica Vida" />

            {/* Mensagens */}
            <div className="flex min-h-105 flex-col gap-2 px-3 py-3">
              <ChatTimestamp>Hoje</ChatTimestamp>
              <ChatBubble variant="in" delay="0.1s">
                Oi! Preciso marcar um horário 🙌
              </ChatBubble>
              <ChatBubble variant="ai" delay="0.3s">
                Olá, Ana! 👋 Claro, eu resolvo isso agora. Qual dia funciona melhor pra você?
              </ChatBubble>
              <QuickReplies options={['Hoje', 'Amanhã', 'Outra data']} delay="0.45s" />
              <ChatBubble variant="in" delay="0.7s">
                Amanhã às 10h?
              </ChatBubble>
              <ChatBubble variant="ai" delay="0.85s">
                Perfeito! ✅ Confirmado com a Dra. Paula.
                <span className="mt-1.5 block">
                  <StatusChip
                    icon={<CalendarCheck className="size-3" aria-hidden="true" />}
                    label="Agendado no calendário"
                  />
                </span>
              </ChatBubble>
              <ChatBubble variant="ai" delay="1.05s">
                Aproveitando: quer <strong>10% de desconto</strong> na primeira avaliação? 🎉
              </ChatBubble>
              <QuickReplies options={['Quero!', 'Agora não']} delay="1.2s" />
              <ChatBubble variant="in" delay="1.45s">
                Quero!
              </ChatBubble>
              <ChatBubble variant="ai" delay="1.6s">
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
      </div>

      {/* Chips flutuantes: offsets negativos pendem do frame do celular;
          no mobile a base é menor para o chip não escapar do viewport. */}
      <FloatingChip icon={Zap} label="IA respondeu em 2s" className="-left-2 top-14 sm:-left-12" />
      <FloatingChip icon={Check} label="Lead capturado" className="-right-4 top-36 sm:-right-10" />
      <FloatingChip
        icon={MessageCircle}
        label="24/7 no WhatsApp"
        className="-left-4 bottom-24 sm:-left-10"
      />
    </div>
  );
}
