'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Search, X } from 'lucide-react';

const SEARCH_DEBOUNCE_MS = 400;

/**
 * Busca de conversas com debounce: mantém o estado do input e reflete o
 * termo em ?q= via router.replace (preservando o filtro de status),
 * 400ms após parar de digitar. Enter busca na hora; Escape limpa.
 */
export function ConversationSearch({
  initialQuery,
  status,
}: {
  initialQuery: string;
  status: string;
}) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const previousQuery = useRef(initialQuery);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const navigate = useCallback(
    (value: string) => {
      const params = new URLSearchParams();
      if (status !== 'ALL') params.set('status', status);
      const trimmed = value.trim();
      if (trimmed.length > 0) params.set('q', trimmed);
      const qs = params.toString();
      router.replace(qs ? `/painel/conversas?${qs}` : '/painel/conversas');
    },
    [router, status],
  );

  // Sincroniza com navegações externas (ex.: link "limpar filtros").
  useEffect(() => {
    const raf = requestAnimationFrame(() => setQuery(initialQuery));
    return () => cancelAnimationFrame(raf);
  }, [initialQuery]);

  useEffect(() => {
    if (previousQuery.current === query) return;
    previousQuery.current = query;
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => navigate(query), SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, [query, navigate]);

  useEffect(
    () => () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    },
    [],
  );

  return (
    <div className="relative w-full sm:max-w-xs">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            if (debounceTimer.current) clearTimeout(debounceTimer.current);
            navigate(query);
          } else if (event.key === 'Escape') {
            setQuery('');
          }
        }}
        placeholder="Buscar por nome, telefone ou mensagem…"
        aria-label="Buscar conversas"
        className="h-10 w-full rounded-lg border border-border bg-input/40 pl-9 pr-9 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30"
      />
      {query.length > 0 && (
        <button
          type="button"
          onClick={() => setQuery('')}
          aria-label="Limpar busca"
          title="Limpar busca"
          className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
