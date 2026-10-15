'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Smile } from 'lucide-react';
import { Button } from '@smartatende/ui';

import { EMOJI_CATEGORIES, filterEmojis, insertEmojiAt } from '@/lib/emoji';

/**
 * Liga o seletor a um campo (input/textarea) do mesmo formulário:
 * insere o emoji na posição do cursor (substituindo a seleção) e devolve
 * o foco com o cursor logo após o emoji.
 */
export function useEmojiInsert(
  fieldId: string,
  value: string,
  onChange: (value: string) => void,
): (emoji: string) => void {
  return (emoji: string) => {
    const field = document.getElementById(fieldId) as HTMLInputElement | HTMLTextAreaElement | null;
    const start = field?.selectionStart ?? value.length;
    const end = field?.selectionEnd ?? value.length;
    const insertion = insertEmojiAt(value, emoji, start, end);
    onChange(insertion.value);
    if (field) {
      requestAnimationFrame(() => {
        field.focus();
        field.setSelectionRange(insertion.cursor, insertion.cursor);
      });
    }
  };
}

/**
 * Seletor visual de emojis (sem dependência nova): botão que expande um
 * painel com grade curada, busca por rótulo em PT e inserção no campo
 * via `onPick`. O painel fica aberto após escolher (dá para inserir
 * vários), fecha com Esc, clique fora ou no próprio botão.
 */
export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  const filtered = useMemo(() => filterEmojis(query), [query]);

  return (
    <div ref={rootRef} className="relative inline-block">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label="Abrir seletor de emojis"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((current) => !current);
          setQuery('');
        }}
      >
        <Smile data-icon="inline-start" aria-hidden="true" />
        Emoji
      </Button>

      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label="Seletor de emojis"
          className="absolute right-0 top-full z-30 mt-1 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center gap-2 rounded-lg border border-input bg-input/40 px-3">
            <span className="text-muted-foreground" aria-hidden="true">
              🔍
            </span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar emoji (ex.: fogo, coração)…"
              autoComplete="off"
              aria-label="Buscar emoji"
              className="h-9 w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
          </div>

          {filtered.length === 0 ? (
            <p className="px-1 py-3 text-sm text-muted-foreground">
              Nenhum emoji encontrado para “{query}”.
            </p>
          ) : query.trim() ? (
            // Buscando: grade achatada dos resultados.
            <div className="grid max-h-64 grid-cols-8 gap-0.5 overflow-y-auto pr-1">
              {filtered.map((emoji) => (
                <EmojiButton key={emoji.char} emoji={emoji} onPick={onPick} />
              ))}
            </div>
          ) : (
            // Sem busca: categorias com título.
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {EMOJI_CATEGORIES.map((category) => (
                <section key={category.title}>
                  <h4 className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {category.title}
                  </h4>
                  <div className="grid grid-cols-8 gap-0.5">
                    {category.emojis.map((emoji) => (
                      <EmojiButton key={emoji.char} emoji={emoji} onPick={onPick} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function EmojiButton({
  emoji,
  onPick,
}: {
  emoji: { char: string; label: string };
  onPick: (char: string) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Inserir emoji: ${emoji.label}`}
      title={emoji.label}
      onClick={() => onPick(emoji.char)}
      className="flex size-9 items-center justify-center rounded-lg text-xl leading-none outline-none transition-colors hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {emoji.char}
    </button>
  );
}
