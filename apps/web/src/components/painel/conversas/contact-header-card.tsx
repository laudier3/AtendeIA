'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

/**
 * Cartão do contato no topo da conversa — STICKY sob o header do painel
 * (top-16/z-30) para o operador nunca perder com quem fala ao rolar.
 * NO MOBILE o cartão colapsa em avatar + nome + ícone de expandir: tocar
 * revela telefone, data, nota e ações — liberando espaço vertical para a
 * thread de mensagens. No desktop (sm+) tudo fica sempre à vista.
 */
export function ContactHeaderCard({
  avatar,
  title,
  meta,
  aside,
}: {
  avatar: ReactNode;
  title: ReactNode;
  /** Telefone + data de início — sempre visíveis no desktop. */
  meta: ReactNode;
  /** Nota da avaliação + ações (encerrar/excluir) — fixo no desktop, expandível no mobile. */
  aside: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <section
      aria-label="Contato da conversa"
      className="sticky top-16 z-30 rounded-2xl border border-border/60 bg-card/95 backdrop-blur-xl"
    >
      <div className="flex items-center gap-3 px-4 py-3 sm:gap-4 sm:px-5 sm:py-4">
        {avatar}
        <div className="min-w-0 flex-1">
          {title}
          <div
            id="contato-detalhes"
            className={`${expanded ? 'flex' : 'hidden'} sm:flex mt-0.5 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground`}
          >
            {meta}
          </div>
        </div>
        <div className="hidden items-center gap-2 sm:flex">{aside}</div>
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          aria-controls="contato-detalhes"
          aria-label={expanded ? 'Ocultar informações do contato' : 'Ver informações do contato'}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 sm:hidden"
        >
          {expanded ? (
            <ChevronUp className="size-5" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-5" aria-hidden="true" />
          )}
        </button>
      </div>
      {/* Nota e ações no mobile: só quando expandido (menos distração na thread). */}
      {expanded && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 px-4 py-3 sm:hidden">
          {aside}
        </div>
      )}
    </section>
  );
}
