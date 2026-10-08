'use client';

import { useActionState } from 'react';
import { Loader2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { saveAgentAction, type AgentState } from '@/app/actions/agent';
import { Banner } from '@/components/auth/fields';
import type { AgentSaveInput } from '@/lib/ai/agent-store';

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';
const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';

const RESPONSE_LENGTH_LABELS: Array<{ value: AgentSaveInput['responseLength']; label: string }> = [
  { value: 'curto', label: 'Curto — 1 a 2 frases' },
  { value: 'medio', label: 'Médio — 1 a 3 parágrafos (padrão)' },
  { value: 'longo', label: 'Longo — respostas detalhadas' },
];

/** Campo com erro do Zod da action (primeira mensagem). */
function fieldError(state: AgentState, field: string): string | null {
  return state.errors?.[field]?.[0] ?? null;
}

function ErrorHint({ text }: { text: string | null }) {
  if (!text) return null;
  return <span className="text-xs text-destructive">{text}</span>;
}

/**
 * Editor de personalidade da IA (spec §7): nome, tom, personalidade,
 * idioma, objetivo, emojis e tamanho das respostas. A IA NUNCA diz ser
 * pessoa real — regra fixa do prompt, não configurável. A permissão
 * real é da server action (revalidada no servidor).
 */
export function AgentForm({ initial }: { initial: AgentSaveInput }) {
  const [state, action, isPending] = useActionState<AgentState, FormData>(saveAgentAction, {});

  return (
    <form action={action} noValidate className="space-y-6">
      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">
            Nome da atendente
          </span>
          <input
            name="name"
            defaultValue={initial.name}
            maxLength={80}
            placeholder="Ex.: Ana"
            className={INPUT_CLASS}
          />
          <ErrorHint text={fieldError(state, 'name')} />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">Idioma</span>
          <input
            name="language"
            defaultValue={initial.language}
            maxLength={30}
            placeholder="Ex.: pt-BR"
            className={INPUT_CLASS}
          />
          <ErrorHint text={fieldError(state, 'language')} />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">Tom de voz</span>
          <input
            name="tone"
            defaultValue={initial.tone}
            maxLength={200}
            placeholder="Ex.: profissional e acolhedor"
            className={INPUT_CLASS}
          />
          <ErrorHint text={fieldError(state, 'tone')} />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">
            Tamanho das respostas
          </span>
          <select
            name="responseLength"
            defaultValue={initial.responseLength}
            className={INPUT_CLASS}
          >
            {RESPONSE_LENGTH_LABELS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <ErrorHint text={fieldError(state, 'responseLength')} />
        </label>

        <label className="lg:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-foreground">Personalidade</span>
          <textarea
            name="personality"
            defaultValue={initial.personality}
            rows={2}
            maxLength={200}
            placeholder="Ex.: amigável, paciente e prestativa"
            className={TEXTAREA_CLASS}
          />
          <ErrorHint text={fieldError(state, 'personality')} />
        </label>

        <label className="lg:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-foreground">
            Objetivo da atendente
          </span>
          <textarea
            name="objective"
            defaultValue={initial.objective}
            rows={3}
            maxLength={1000}
            placeholder="Ex.: Atender clientes, tirar dúvidas sobre os serviços e encaminhar para um humano quando necessário."
            className={TEXTAREA_CLASS}
          />
          <ErrorHint text={fieldError(state, 'objective')} />
        </label>
      </div>

      <label className="flex items-start gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          name="useEmojis"
          defaultChecked={initial.useEmojis}
          className="mt-0.5 size-4 accent-primary"
        />
        <span>
          Usar emojis nas respostas
          <span className="block text-xs text-muted-foreground">
            Com moderação, para dar leveza — ou desative para um atendimento sóbrio.
          </span>
        </span>
      </label>

      <p className="text-xs text-muted-foreground">
        A IA fala de forma humana, mas nunca mente dizendo que é uma pessoa real — essa regra é fixa
        e não pode ser desativada.
      </p>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : (
            'Salvar personalidade'
          )}
        </Button>
      </div>
    </form>
  );
}
