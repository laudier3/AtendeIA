'use client';

// ─── Seleção de contatos para campanhas (Fase 9) ──────────────────
// Contexto com Set<string> + checkbox por linha + barra fixa inferior
// "N selecionados · Criar campanha". MVP documentado: a seleção NÃO
// persiste entre páginas — a navegação leva os ids na URL
// (?contatos=uuid,uuid,…) e a página nova revalida a posse no servidor.
// O provider vive DENTRO da página de Leads: trocar de página/filtro
// remonta o client e a seleção zera (sem seleção "fantasma" de contatos
// que não estão mais na tela).

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Button } from '@smartatende/ui';
import { Send } from 'lucide-react';

type SelectionContextValue = {
  selected: Set<string>;
  toggle: (id: string) => void;
  selectAll: (ids: string[]) => void;
  clearAll: () => void;
};

const SelectionContext = createContext<SelectionContextValue | null>(null);

export function ContactSelectionProvider({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const value = useMemo<SelectionContextValue>(
    () => ({
      selected,
      toggle: (id: string) => {
        setSelected((current) => {
          const next = new Set(current);
          if (next.has(id)) {
            next.delete(id);
          } else {
            next.add(id);
          }
          return next;
        });
      },
      selectAll: (ids: string[]) => {
        setSelected((current) => {
          const next = new Set(current);
          for (const id of ids) next.add(id);
          return next;
        });
      },
      clearAll: () => setSelected(new Set()),
    }),
    [selected],
  );

  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

function useSelection(): SelectionContextValue {
  const value = useContext(SelectionContext);
  if (!value) throw new Error('useSelection fora do ContactSelectionProvider');
  return value;
}

/**
 * Checkbox de UMA linha. Fica FORA do Link da linha (o resto da linha é
 * o Link para o detalhe): o clique aqui não navega, e o toggle nativo
 * dispara o onChange normalmente — preventDefault no onClick mataria o
 * evento de change e o checkbox controlado nunca mudaria de estado.
 */
export function ContactCheckbox({ contactId, name }: { contactId: string; name: string }) {
  const { selected, toggle } = useSelection();
  return (
    <input
      type="checkbox"
      checked={selected.has(contactId)}
      onChange={() => toggle(contactId)}
      aria-label={`Selecionar ${name}`}
      className="size-4 shrink-0 cursor-pointer accent-primary"
    />
  );
}

/** "Selecionar todos desta página" (a seleção é por página — MVP). */
export function SelectAllPageCheckbox({ ids }: { ids: string[] }) {
  const { selected, selectAll, clearAll } = useSelection();
  const allSelected = ids.length > 0 && ids.every((id) => selected.has(id));
  return (
    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
      <input
        type="checkbox"
        checked={allSelected}
        onChange={() => (allSelected ? clearAll() : selectAll(ids))}
        className="size-4 cursor-pointer accent-primary"
      />
      {allSelected ? 'Limpar seleção' : 'Selecionar esta página'}
    </label>
  );
}

/** Barra fixa inferior com a ação de criar campanha para a seleção. */
export function ContactSelectionBar() {
  const { selected, clearAll } = useSelection();
  if (selected.size === 0) return null;

  const csv = [...selected].join(',');
  return (
    <div
      role="region"
      aria-label="Seleção de contatos"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 px-4 py-3 backdrop-blur"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-3">
        <span className="text-sm font-medium">
          {selected.size} {selected.size === 1 ? 'contato selecionado' : 'contatos selecionados'}
        </span>
        <Button type="button" variant="ghost" className="h-8 px-2 text-xs" onClick={clearAll}>
          Limpar
        </Button>
        <Button
          className="ml-auto"
          render={
            <Link href={`/painel/campanhas/nova?contatos=${csv}`} prefetch={false}>
              <Send data-icon="inline-start" aria-hidden="true" />
              Criar campanha
            </Link>
          }
        />
      </div>
    </div>
  );
}
