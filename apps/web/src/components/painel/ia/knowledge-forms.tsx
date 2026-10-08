'use client';

import { useActionState, useState } from 'react';
import { CirclePlus, Loader2, Trash2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { saveFaqAction, savePoliciesAction, type KnowledgeState } from '@/app/actions/knowledge';
import { Banner } from '@/components/auth/fields';
import type { FaqItemInput, PolicyItemInput } from '@/lib/ai/knowledge-core';

const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';
const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';

/** Formulário de itens {chave, valor} com add/remove — o state é um
 * array de {left, right} e a serialização vira o itemsJson da action. */
function useItemRows<T extends { left: string; right: string }>(initial: Array<[string, string]>) {
  const [rows, setRows] = useState<T[]>(initial.map(([left, right]) => ({ left, right }) as T));
  const addRow = () => setRows((current) => [...current, { left: '', right: '' } as T]);
  const removeRow = (index: number) => setRows((current) => current.filter((_, i) => i !== index));
  const updateRow = (index: number, patch: Partial<{ left: string; right: string }>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  return { rows, addRow, removeRow, updateRow };
}

type ItemRow = { left: string; right: string };

function serializeItems(rows: ItemRow[], leftKey: string, rightKey: string): string {
  return JSON.stringify(
    rows
      .filter((row) => row.left.trim().length > 0 || row.right.trim().length > 0)
      .map((row) => ({ [leftKey]: row.left.trim(), [rightKey]: row.right.trim() })),
  );
}

function FormBanner({ state }: { state: KnowledgeState }) {
  if (state.message) {
    return <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>;
  }
  if (state.errors?.itemsJson?.[0]) {
    return <Banner tone="destructive">{state.errors.itemsJson[0]}</Banner>;
  }
  return null;
}

/**
 * Editor de FAQ — lista dinâmica pergunta/resposta serializada em
 * itemsJson (padrão servicesJson da empresa). A lista do formulário é a
 * fonte da verdade: salvar substitui a FAQ inteira do tenant (a IA
 * consulta via tool get_faq em tempo real).
 */
export function FaqForm({ initial }: { initial: FaqItemInput[] }) {
  const [state, action, isPending] = useActionState<KnowledgeState, FormData>(saveFaqAction, {});
  const { rows, addRow, removeRow, updateRow } = useItemRows<ItemRow>(
    initial.map((item) => [item.question, item.answer]),
  );

  return (
    <form action={action} noValidate className="space-y-4">
      <input type="hidden" name="itemsJson" value={serializeItems(rows, 'question', 'answer')} />

      <FormBanner state={state} />

      {rows.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">
          Nenhuma pergunta frequente cadastrada ainda.
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row, index) => (
            <li key={index} className="grid gap-2 rounded-xl border border-border/60 p-3">
              <input
                aria-label={`Pergunta ${index + 1}`}
                value={row.left}
                maxLength={300}
                placeholder="Pergunta (ex.: Quais formas de pagamento vocês aceitam?)"
                onChange={(event) => updateRow(index, { left: event.target.value })}
                className={INPUT_CLASS}
              />
              <textarea
                aria-label={`Resposta ${index + 1}`}
                value={row.right}
                rows={2}
                maxLength={2000}
                placeholder="Resposta da IA para esta pergunta…"
                onChange={(event) => updateRow(index, { right: event.target.value })}
                className={TEXTAREA_CLASS}
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label={`Remover pergunta ${index + 1}`}
                  onClick={() => removeRow(index)}
                >
                  <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={addRow}>
          <CirclePlus data-icon="inline-start" className="size-4" aria-hidden="true" />
          Adicionar pergunta
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : (
            'Salvar FAQ'
          )}
        </Button>
      </div>
    </form>
  );
}

/**
 * Editor de políticas/regras — mesmo padrão da FAQ. Salvar substitui só
 * os itens POLICY/RULE do tenant (get_business_info); os dados
 * institucionais (INFO) pertencem ao formulário da empresa e nunca são
 * tocados aqui.
 */
export function PoliciesForm({ initial }: { initial: PolicyItemInput[] }) {
  const [state, action, isPending] = useActionState<KnowledgeState, FormData>(
    savePoliciesAction,
    {},
  );
  const { rows, addRow, removeRow, updateRow } = useItemRows<ItemRow>(
    initial.map((item) => [item.title, item.content]),
  );

  return (
    <form action={action} noValidate className="space-y-4">
      <input type="hidden" name="itemsJson" value={serializeItems(rows, 'title', 'content')} />

      <FormBanner state={state} />

      {rows.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">
          Nenhuma política ou regra cadastrada ainda.
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row, index) => (
            <li key={index} className="grid gap-2 rounded-xl border border-border/60 p-3">
              <input
                aria-label={`Título da regra ${index + 1}`}
                value={row.left}
                maxLength={120}
                placeholder="Título (ex.: Política de troca)"
                onChange={(event) => updateRow(index, { left: event.target.value })}
                className={INPUT_CLASS}
              />
              <textarea
                aria-label={`Conteúdo da regra ${index + 1}`}
                value={row.right}
                rows={2}
                maxLength={2000}
                placeholder="Regra que a IA deve seguir no atendimento…"
                onChange={(event) => updateRow(index, { right: event.target.value })}
                className={TEXTAREA_CLASS}
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  aria-label={`Remover regra ${index + 1}`}
                  onClick={() => removeRow(index)}
                >
                  <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={addRow}>
          <CirclePlus data-icon="inline-start" className="size-4" aria-hidden="true" />
          Adicionar regra
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : (
            'Salvar políticas'
          )}
        </Button>
      </div>
    </form>
  );
}
