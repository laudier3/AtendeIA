'use client';

import { useEffect, useRef, useState } from 'react';
import { Badge, cn } from '@smartatende/ui';
import { Loader2, MessageCircleQuestion, SendHorizontal, X } from 'lucide-react';

import { dispatchOpenFeedback } from '@/components/shared/feedback-dialog';

/**
 * Chat de suporte do SaaS (tira-dúvidas dos clientes da smartatende) —
 * bolha flutuante no painel (montada no layout, o estado da conversa
 * sobrevive à navegação) e na home (visitantes também conversam com a
 * IA — a rota aceita sessão anônima com rate limit por IP). Turno SEM
 * streaming via POST /api/suporte/chat: a IA responde SÓ com a FAQ
 * oficial do produto; fora dela, orienta o e-mail de suporte. Conversa
 * EFÊMERA — nada é gravado no servidor. FAQ chega pronta do server
 * (props), atualizada a cada navegação.
 */

type UiMessage = { id: string; role: 'user' | 'assistant'; content: string };

export type SupportFaqChip = { id: string; question: string };

const GENERIC_ERROR = 'Não foi possível obter resposta agora. Tente novamente em instantes.';

const WELCOME_MESSAGE: UiMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Olá! Eu sou o suporte da smartatende. Posso tirar dúvidas sobre o produto com base nas perguntas frequentes abaixo — ou escreva sua pergunta diretamente. Se eu não souber, indico o e-mail da nossa equipe.',
};

export function SupportChatWidget({
  faq,
  feedbackLink = false,
}: {
  faq: SupportFaqChip[];
  /** Painel (usuário autenticado) também oferece o envio de feedback —
   * a home pública fica só com o chat (o envio exige sessão). */
  feedbackLink?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<UiMessage[]>([WELCOME_MESSAGE]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Fecha com Escape (padrão dos modais do painel).
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Mantém a rolagem no fim conforme chegam mensagens.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, loading, open]);

  async function send(content: string, baseId: string) {
    if (!content.trim() || loading) return;
    setError(null);
    setDegraded(false);

    // Histórico limitado na borda (schema: máx. 20) — janela deslizante.
    // O id vem do chamador (event handler): Date.now() é impuro e não pode
    // viver aqui (react-hooks/purity).
    const history: UiMessage[] = [...messages, { id: `user-${baseId}`, role: 'user', content }];
    setMessages(history);
    setLoading(true);

    try {
      const response = await fetch('/api/suporte/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: history.slice(-20).map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        content?: string;
        degraded?: boolean;
        error?: string;
      } | null;
      if (!response.ok) throw new Error(body?.error ?? GENERIC_ERROR);

      setMessages((prev) => [
        ...prev,
        { id: `assistant-${baseId}`, role: 'assistant', content: body?.content ?? '' },
      ]);
      setDegraded(Boolean(body?.degraded));
    } catch (err) {
      setError(err instanceof Error ? err.message : GENERIC_ERROR);
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = input.trim();
    if (!content) return;
    setInput('');
    void send(content, `msg-${Date.now()}`);
  }

  return (
    <>
      {/* Painel do chat (bolha + painel abaixo do tour z-[60] e do loading). */}
      {open && (
        <section
          aria-label="Suporte smartatende"
          role="dialog"
          aria-modal="false"
          className="fixed bottom-20 right-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-border/60 bg-card shadow-xl"
        >
          <header className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3">
            <p className="flex items-center gap-2 text-sm font-semibold tracking-tight">
              <MessageCircleQuestion className="size-4 text-primary" aria-hidden="true" />
              Suporte smartatende
            </p>
            <span className="flex items-center gap-2">
              {degraded && (
                <Badge variant="secondary">
                  <span aria-hidden="true">⚙️</span> Modo de contingência
                </Badge>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Fechar chat de suporte"
                className="rounded-lg p-1.5 text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </span>
          </header>

          {faq.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto border-b border-border/60 px-3 py-2">
              {faq.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={loading}
                  onClick={() => void send(item.question, `msg-${Date.now()}`)}
                  className="shrink-0 rounded-full border border-border/60 bg-background/60 px-3 py-1 text-xs text-muted-foreground outline-none transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
                >
                  {item.question}
                </button>
              ))}
            </div>
          )}

          <div
            ref={listRef}
            className="flex max-h-[min(50vh,22rem)] min-h-[12rem] flex-1 flex-col gap-3 overflow-y-auto px-4 py-4"
          >
            {messages.map((message) => (
              <div
                key={message.id}
                className={cn('flex', message.role === 'user' ? 'justify-end' : 'justify-start')}
              >
                <div
                  className={cn(
                    'max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap',
                    message.role === 'user'
                      ? 'rounded-br-md bg-primary text-primary-foreground'
                      : 'rounded-bl-md border border-border/60 bg-background/60 text-foreground',
                  )}
                >
                  {message.content}
                </div>
              </div>
            ))}
            {loading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />A IA está respondendo…
              </p>
            )}
          </div>

          <div className="border-t border-border/60 p-3">
            {error && (
              <p
                role="alert"
                className="mb-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {error}
              </p>
            )}
            <form onSubmit={handleSubmit} className="flex items-end gap-2">
              <label htmlFor="support-chat-input" className="sr-only">
                Mensagem para o suporte
              </label>
              <textarea
                id="support-chat-input"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder="Digite sua dúvida… (Enter envia, Shift+Enter quebra linha)"
                rows={2}
                className="h-auto max-h-40 min-h-10 flex-1 resize-y rounded-lg border border-input bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
              />
              <button
                type="submit"
                disabled={loading || input.trim().length === 0}
                aria-label="Enviar mensagem ao suporte"
                className="rounded-lg bg-primary p-2 text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
              >
                <SendHorizontal className="size-4" aria-hidden="true" />
              </button>
            </form>
            <p className="mt-2 text-center text-xs text-muted-foreground">
              Precisa de uma pessoa? Escreva para{' '}
              <a
                href="mailto:suporte@smartatende.com"
                className="font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                suporte@smartatende.com
              </a>{' '}
              — respondemos em até 1 dia útil.
            </p>
            {feedbackLink && (
              <p className="mt-1.5 text-center text-xs text-muted-foreground">
                Tem uma sugestão ou encontrou um problema?{' '}
                <button
                  type="button"
                  onClick={() => dispatchOpenFeedback()}
                  className="font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  Enviar feedback
                </button>
              </p>
            )}
          </div>
        </section>
      )}

      {/* Bolha flutuante */}
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={open ? 'Fechar suporte' : 'Abrir suporte'}
        aria-expanded={open}
        className="fixed bottom-4 right-4 z-50 flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg outline-none transition-transform hover:scale-105 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {open ? (
          <X className="size-5" aria-hidden="true" />
        ) : (
          <MessageCircleQuestion className="size-5" aria-hidden="true" />
        )}
      </button>
    </>
  );
}
