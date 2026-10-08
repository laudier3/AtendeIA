'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Send } from 'lucide-react';

import { Button } from '@smartatende/ui';

type HumanComposerProps = {
  conversationId: string;
  /** Conexão ACTIVE do tenant existe? Sem ela o envio fica desabilitado
   * (checado no RSC — o client nunca consulta conexões). */
  hasActiveConnection: boolean;
  /** AWAITING_HUMAN — dica de que o cliente espera um humano. */
  awaitingHuman: boolean;
  /** HUMAN_ACTIVE — atendimento humano em curso; a IA está bloqueada
   * 60 min após a última resposta humana (regra backend, spec §16). */
  humanActive: boolean;
};

/**
 * Composer do HUMANO na conversa (Fase do WhatsApp): envia via POST em
 * /api/painel/conversas/[id]/messages. A resposta do servidor decide o
 * desfecho (Graph falhou → nada é gravado e o erro aparece aqui); sucesso
 * limpa o campo e o refresh atualiza o badge de status (a mensagem em si
 * chega pelo SSE/polling do ConversationFeed). Sem conexão ACTIVE o envio
 * fica desabilitado com aviso honesto. Cada envio grava HUMAN_ACTIVE +
 * lastHumanMessageAt — a IA só reassume por keyword do cliente, pelo
 * botão "Devolver para a IA" ou após a janela de 60 minutos.
 */
export function HumanComposer({
  conversationId,
  hasActiveConnection,
  awaitingHuman,
  humanActive,
}: HumanComposerProps) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = text.trim();
    if (!body || pending || !hasActiveConnection) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/painel/conversas/${conversationId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setError(data?.error ?? 'Não foi possível enviar. Tente novamente.');
        return;
      }
      setText('');
      // Status da conversa (→ HUMAN_ACTIVE) é renderizado pelo RSC — o
      // refresh revalida o badge; o feed pega a linha OUTBOUND sozinho.
      router.refresh();
    } catch {
      setError('Não foi possível enviar. Verifique sua conexão e tente novamente.');
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      aria-label="Resposta"
      className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5"
    >
      <p className="text-sm font-medium text-foreground">Responder pelo painel</p>

      {awaitingHuman ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Cliente aguardando humano — responda por aqui; a IA volta a responder depois.
        </p>
      ) : humanActive ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Atendimento humano em andamento — a IA fica silenciosa por até 60 min após sua resposta
          (ou use “Devolver para a IA” para liberar antes).
        </p>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">
          Sua resposta é enviada pelo WhatsApp do painel e a conversa volta a ficar ativa.
        </p>
      )}

      <form onSubmit={handleSubmit} className="mt-3 flex items-end gap-2">
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          disabled={!hasActiveConnection || pending}
          maxLength={4096}
          rows={2}
          aria-label="Mensagem para o cliente"
          placeholder={
            hasActiveConnection
              ? 'Digite sua mensagem…'
              : 'Conecte o WhatsApp em Integrações para responder por aqui'
          }
          className="w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60"
        />
        <Button type="submit" disabled={!hasActiveConnection || pending || text.trim() === ''}>
          {pending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Enviando…
            </>
          ) : (
            <>
              <Send data-icon="inline-start" className="size-3.5" aria-hidden="true" />
              Enviar
            </>
          )}
        </Button>
      </form>

      {!hasActiveConnection && (
        <p className="mt-2 text-xs text-muted-foreground">
          Nenhuma conexão do WhatsApp ativa — sem ela não é possível enviar mensagens pelo painel.{' '}
          <a
            href="/painel/integracoes"
            className="text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Ver integrações
          </a>
        </p>
      )}

      {error ? (
        <p
          role="alert"
          className="mt-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}
    </section>
  );
}
