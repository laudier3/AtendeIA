// ─── Orquestrador do turno do agente ──────────────────────────────
// A mesma técnica do projeto de referência (ai/seller-core.ts): system
// prompt dinâmico → chatCompletion (tools prontas para as Fases 3–5) →
// resposta + usage. Se o LLM falhar, o usuário recebe o fallback
// rule-based honesto (nunca fica sem resposta e nunca vê um erro cru).
// Função pura de infraestrutura (sem banco/Next): o provider é injetado
// via factory, o que permite teste unitário sem rede.

import type { AiChatProvider, ChatMessage } from '@/lib/ai/provider';
import { getAiProvider } from '@/lib/ai/provider';
import { buildAgentSystemPrompt, type AgentPromptInput } from '@/lib/ai/prompt';
import { generateAgentFallbackReply } from '@/lib/ai/fallback';

export interface AgentTurnInput {
  agent: AgentPromptInput & {
    /** Modelo opcional do agente (default do provider quando null). */
    model?: string | null;
    temperature?: number | null;
  };
  tenantName: string;
  /** Histórico da conversa (user/assistant), último turno do usuário. */
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export type AgentTurnResult = {
  content: string;
  /** Modelo efetivamente usado (para AIUsage); null quando em fallback. */
  model: string | null;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  /** true = LLM falhou e a resposta é o fallback rule-based. */
  degraded: boolean;
  /** Erro real (sem secrets) para log/auditoria; null quando degradado=false. */
  errorMessage: string | null;
};

function providerDefaultModel(provider: AiChatProvider): string {
  return provider.name === 'deepseek' ? 'deepseek-chat' : 'gpt-4o-mini';
}

export async function runAgentTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
  const { agent, tenantName, history } = input;
  const systemPrompt = buildAgentSystemPrompt(agent, tenantName);
  const lastUserMessage = [...history].reverse().find((m) => m.role === 'user')?.content ?? '';

  let provider: AiChatProvider;
  try {
    provider = await getAiProvider();
  } catch (error) {
    return {
      content: generateAgentFallbackReply(lastUserMessage, agent.name),
      model: null,
      usage: null,
      degraded: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt }, ...history];

  try {
    // exactOptionalPropertyTypes: só envia as opções que o agente define.
    const response = await provider.chatCompletion({
      messages,
      ...(agent.model ? { model: agent.model } : {}),
      ...(agent.temperature !== null && agent.temperature !== undefined
        ? { temperature: agent.temperature }
        : {}),
    });

    return {
      content: response.content,
      model: agent.model ?? (process.env.AI_MODEL || providerDefaultModel(provider)),
      usage: response.usage,
      degraded: false,
      errorMessage: null,
    };
  } catch (error) {
    // Fallback honesto: acolhe, avisa a indisponibilidade e sugere contato.
    return {
      content: generateAgentFallbackReply(lastUserMessage, agent.name),
      model: null,
      usage: null,
      degraded: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}
