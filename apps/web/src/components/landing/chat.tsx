import type { ReactNode } from 'react';
import { cn } from '@smartatende/ui';
import { MoreVertical, PhoneCall, Plus, Send, Smile, Video } from 'lucide-react';

/*
 * Primitivas visuais de conversa no estilo WhatsApp (somente apresentação),
 * reutilizadas no mockup do celular (hero) e na seção "Como funciona".
 * Sem lógica ou estado — servem apenas para demonstrar o produto.
 */

/** Moldura externa da tela de conversa — `dark` mantém o mockup sempre
 *  escuro (screenshot do produto), mesmo com o tema claro na página. */
export function ChatShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'dark relative flex flex-col overflow-hidden border border-white/10 bg-[#0a141a]',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Avatar com iniciais em gradiente verde. */
export function ChatAvatar({ initials, className }: { initials: string; className?: string }) {
  return (
    <span
      className={cn(
        'flex size-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary to-emerald-700 text-xs font-bold text-primary-foreground',
        className,
      )}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}

/** Cabeçalho de conversa: avatar, nome, status online e ações. */
export function ChatHeader({ initials, name }: { initials: string; name: string }) {
  return (
    <div className="flex items-center gap-2.5 border-b border-white/5 bg-white/[0.03] px-3 py-2.5">
      <ChatAvatar initials={initials} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-white">{name}</p>
        <p className="flex items-center gap-1.5 text-[11px] text-emerald-400/90">
          <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
          smartatende · online
        </p>
      </div>
      <div className="flex items-center gap-1 text-white/50">
        <Video className="size-4" aria-hidden="true" />
        <PhoneCall className="size-4" aria-hidden="true" />
        <MoreVertical className="size-4" aria-hidden="true" />
      </div>
    </div>
  );
}

/** Balão de mensagem — `in` é o cliente; `ai` é o bot (verde). */
export function ChatBubble({
  variant,
  delay,
  children,
}: {
  variant: 'in' | 'ai';
  delay?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn('flex animate-msg-in', variant === 'in' ? 'justify-start' : 'justify-end')}
      style={delay ? { animationDelay: delay } : undefined}
    >
      <div
        className={cn(
          'max-w-[85%] rounded-2xl px-3 py-2 text-[13px] leading-relaxed shadow-sm',
          variant === 'in'
            ? 'rounded-tl-md bg-white/10 text-white shadow-black/20'
            : 'rounded-tr-md bg-primary text-primary-foreground shadow-primary/25',
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** Botões de resposta rápida dentro da conversa. */
export function QuickReplies({ options, delay }: { options: string[]; delay?: string }) {
  return (
    <div
      className="flex animate-msg-in flex-wrap justify-end gap-1.5"
      style={delay ? { animationDelay: delay } : undefined}
    >
      {options.map((option) => (
        <span
          key={option}
          className="rounded-full border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
        >
          {option}
        </span>
      ))}
    </div>
  );
}

/** Etiqueta de status dentro da conversa (ex.: "Agendado", "Lead capturado"). */
export function StatusChip({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary">
      {icon}
      {label}
    </span>
  );
}

/** Indicador "digitando…" com três pontos animados. */
export function TypingDots() {
  return (
    <div className="flex animate-msg-in justify-start">
      <div className="flex items-center gap-1 rounded-2xl rounded-tl-md bg-white/10 px-3 py-2.5">
        {['0s', '0.15s', '0.3s'].map((delay) => (
          <span
            key={delay}
            className="size-1.5 animate-dot-bounce rounded-full bg-white/60"
            style={{ animationDelay: delay }}
            aria-hidden="true"
          />
        ))}
      </div>
    </div>
  );
}

/** Barra de digitação no rodapé da conversa. */
export function ChatInput() {
  return (
    <div className="flex items-center gap-2 border-t border-white/5 bg-white/[0.03] px-3 py-2.5">
      <Plus className="size-4.5 text-white/40" aria-hidden="true" />
      <span className="flex-1 truncate rounded-full bg-white/5 px-3.5 py-2 text-xs text-white/40">
        Mensagem
      </span>
      <Smile className="size-4.5 text-white/40" aria-hidden="true" />
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md shadow-primary/30">
        <Send className="size-3.5" aria-hidden="true" />
      </span>
    </div>
  );
}

/** Marca de horário centralizada (como no WhatsApp). */
export function ChatTimestamp({ children }: { children: ReactNode }) {
  return (
    <p className="flex animate-msg-in justify-center py-1 text-[10px] text-white/35">
      <span className="rounded-md bg-black/25 px-2 py-0.5">{children}</span>
    </p>
  );
}
