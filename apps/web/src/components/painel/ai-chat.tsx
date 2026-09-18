'use client';

import { useEffect, useRef, useState } from 'react';
import { Badge, Button, cn } from '@smartatende/ui';
import { Loader2, MessageSquarePlus, SendHorizontal, Sparkles } from 'lucide-react';

/**
 * Chat de IA do painel (Fase 3) — mesma técnica do projeto de referência:
 * turno SEM streaming via POST /api/painel/ai/chat (valida, persiste e
 * devolve a resposta; se o LLM falhar, chega o fallback honesto com
 * `degraded`). A lista de conversas e as mensagens são REAIS do banco do
 * tenant logado — nada de estado fake local.
 */

type UiMessage = { id: string; role: 'user' | 'assistant'; content: string };

export type AiChatConversation = {
  id: string;
  title: string | null;
  lastMessageAt: Date;
};

const GENERIC_ERROR = 'Não foi possível obter resposta agora. Tente novamente em instantes.';

function formatConversationDate(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function AiChat({ initialConversations }: { initialConversations: AiChatConversation[] }) {
  const [conversations, setConversations] = useState<AiChatConversation[]>(initialConversations);
  const [activeId, setActiveId] = useState<string | null>(initialConversations[0]?.id ?? null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Histórico REAL da conversa selecionada (GET com anti-IDOR no servidor).
  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!activeId) {
        // Não limpa messages aqui: startNewConversation já esvaziou o
        // composer. Limpar de novo neste effect correria com o submit
        // (effects rodam assíncronos) e apagaria a bolha otimista logo
        // antes da resposta chegar.
        return;
      }
      setLoadingHistory(true);
      setError(null);
      setDegraded(false);
      try {
        const response = await fetch(
          `/api/painel/ai/chat?conversationId=${encodeURIComponent(activeId)}`,
        );
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          if (!cancelled) setError(body?.error ?? 'Não foi possível carregar a conversa.');
          return;
        }
        const body = (await response.json()) as { messages: UiMessage[] };
        if (!cancelled) setMessages(body.messages);
      } catch {
        if (!cancelled) setError('Não foi possível carregar a conversa.');
      } finally {
        if (!cancelled) setLoadingHistory(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  // Mantém a rolagem no fim conforme chegam mensagens.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, loading]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = input.trim();
    if (!content || loading) return;

    setInput('');
    setError(null);
    setDegraded(false);
    const history: UiMessage[] = [...messages, { id: `user-${Date.now()}`, role: 'user', content }];
    setMessages(history);
    setLoading(true);

    try {
      const response = await fetch('/api/painel/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(activeId ? { conversationId: activeId } : {}),
          messages: history.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        content?: string;
        conversationId?: string;
        degraded?: boolean;
        error?: string;
      } | null;
      if (!response.ok) throw new Error(body?.error ?? GENERIC_ERROR);

      setMessages((prev) => [
        ...prev,
        { id: `assistant-${Date.now()}`, role: 'assistant', content: body?.content ?? '' },
      ]);
      setDegraded(Boolean(body?.degraded));

      // Nova conversa criada no servidor → seleciona e atualiza a lista.
      if (body?.conversationId && body.conversationId !== activeId) {
        setActiveId(body.conversationId);
      }
      if (body?.conversationId) {
        setConversations((prev) => {
          const existing = prev.find((c) => c.id === body.conversationId);
          if (existing) {
            // Mesma conversa: sobe na lista mantendo o título REAL (o
            // servidor só define título na criação — não renomear aqui).
            return [
              { ...existing, lastMessageAt: new Date() },
              ...prev.filter((c) => c.id !== existing.id),
            ];
          }
          const item: AiChatConversation = {
            id: body.conversationId as string,
            title: content.trim().slice(0, 60) || null,
            lastMessageAt: new Date(),
          };
          return [item, ...prev];
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : GENERIC_ERROR);
    } finally {
      setLoading(false);
    }
  }

  function startNewConversation() {
    setActiveId(null);
    setMessages([]);
    setError(null);
    setDegraded(false);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[17rem_1fr]">
      {/* Lista de conversas */}
      <aside className="flex flex-col gap-2 rounded-2xl border border-border/60 bg-card/60 p-3 lg:min-h-[min(70vh,36rem)]">
        <Button type="button" onClick={startNewConversation} className="w-full">
          <MessageSquarePlus data-icon="inline-start" className="size-4" aria-hidden="true" />
          Nova conversa
        </Button>
        <nav aria-label="Conversas anteriores" className="flex-1 space-y-1 overflow-y-auto">
          {conversations.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              Suas conversas com a IA aparecem aqui.
            </p>
          ) : (
            conversations.map((conversation) => {
              const active = conversation.id === activeId;
              return (
                <button
                  key={conversation.id}
                  type="button"
                  onClick={() => setActiveId(conversation.id)}
                  {...(active ? { 'aria-current': 'page' as const } : {})}
                  className={cn(
                    'w-full rounded-lg px-3 py-2 text-left outline-none transition-colors',
                    'focus-visible:ring-3 focus-visible:ring-ring/50',
                    active
                      ? 'bg-primary/10 text-foreground ring-1 ring-primary/25'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  <span className="block truncate text-sm font-medium">
                    {conversation.title ?? 'Nova conversa'}
                  </span>
                  <span className="block text-xs opacity-70">
                    {formatConversationDate(new Date(conversation.lastMessageAt))}
                  </span>
                </button>
              );
            })
          )}
        </nav>
      </aside>

      {/* Chat */}
      <section
        aria-label="Conversa com a IA"
        className="flex flex-col rounded-2xl border border-border/60 bg-card/60"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <Sparkles className="size-4 text-primary" aria-hidden="true" />
            Assistente de atendimento
          </p>
          {degraded && (
            <Badge variant="secondary">
              <span aria-hidden="true">⚙️</span> Modo de contingência
            </Badge>
          )}
        </div>

        <div
          ref={listRef}
          className="flex-1 space-y-4 overflow-y-auto px-4 py-4 lg:h-[min(60vh,30rem)]"
        >
          {loadingHistory ? (
            <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Carregando conversa…
            </p>
          ) : messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-4 py-12 text-center">
              <span
                aria-hidden="true"
                className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary ring-1 ring-primary/20"
              >
                <Sparkles className="size-6" />
              </span>
              <p className="text-sm font-medium text-foreground">
                Pergunte qualquer coisa sobre o atendimento da sua empresa
              </p>
              <p className="max-w-md text-xs text-muted-foreground">
                A IA usa as informações do seu agente de atendimento e responde no tom configurado
                para a sua conta.
              </p>
            </div>
          ) : (
            messages.map((message) => (
              <div
                key={message.id}
                className={cn('flex', message.role === 'user' ? 'justify-end' : 'justify-start')}
              >
                <div
                  className={cn(
                    'max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap',
                    message.role === 'user'
                      ? 'rounded-br-md bg-primary text-primary-foreground'
                      : 'rounded-bl-md border border-border/60 bg-background/60 text-foreground',
                  )}
                >
                  {message.content}
                </div>
              </div>
            ))
          )}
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
            <label htmlFor="ai-chat-input" className="sr-only">
              Mensagem para a IA
            </label>
            <textarea
              id="ai-chat-input"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder="Digite sua mensagem… (Enter envia, Shift+Enter quebra linha)"
              rows={2}
              className="h-auto max-h-40 min-h-10 flex-1 resize-y rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
            />
            <Button
              type="submit"
              disabled={loading || input.trim().length === 0}
              aria-label="Enviar mensagem"
            >
              <SendHorizontal className="size-4" aria-hidden="true" />
            </Button>
          </form>
        </div>
      </section>
    </div>
  );
}
