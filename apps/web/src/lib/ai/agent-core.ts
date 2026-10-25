// ─── Orquestrador do turno do agente ──────────────────────────────
// A mesma técnica do projeto de referência (ai/seller-core.ts): system
// prompt dinâmico → chatCompletion com loop de tools (Fase 6) →
// resposta + usage. Se o LLM falhar, o usuário recebe o fallback
// rule-based honesto (nunca fica sem resposta e nunca vê um erro cru).
// Função pura de infraestrutura (sem banco/Next): o provider é injetado
// via factory e o executor de tools é injetado pelo caller (o chat do
// painel não passa tools → comportamento idêntico ao original).

import type { AiChatProvider, ChatMessage } from '@/lib/ai/provider';
import { getAiProvider } from '@/lib/ai/provider';
import {
  buildAgentSystemPrompt,
  type AgentPromptInput,
  type CompanyProfile,
} from '@/lib/ai/prompt';
import { generateAgentFallbackReply } from '@/lib/ai/fallback';
import type { AgentToolSet } from '@/lib/ai/agent-tools';

export interface AgentTurnInput {
  agent: AgentPromptInput & {
    /** Modelo opcional do agente (default do provider quando null). */
    model?: string | null;
    temperature?: number | null;
  };
  tenantName: string;
  /** Histórico da conversa (user/assistant), último turno do usuário. */
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** Tools do agente (Fase 6): definições + executor com tenant ligado.
   * Ausente no chat do painel — a chamada segue sem tools. */
  tools?: AgentToolSet;
  /** Bloco de memória do cliente injetado no prompt (seção delimitada). */
  memoryBlock?: string;
  /** Habilita a instrução de handoff [HANDOFF] no prompt (WhatsApp). */
  handoff?: boolean;
  /** Tenant SEM "Dados da empresa para a IA" cadastrados: o prompt ganha
   * instrução dura de não improvisar informação da empresa (o caller
   * computa via hasAgentKnowledge e passa !hasKnowledge). */
  companyDataUnavailable?: boolean;
  /** Perfil da empresa da configuração obrigatória (segmento, contato,
   * saudação, apresentação, regras de humano) — injetado como INFORMAÇÃO.
   * O caller busca no banco (melhor esforço) e passa quando existe. */
  companyProfile?: CompanyProfile | null;
  /** System prompt pronto para substituir o montado por buildAgentSystemPrompt
   * (ex.: chat de SUPORTE do SaaS, que não usa agente de tenant). Quando
   * presente, agente/tenantName/opções servem só para o fallback. */
  systemPromptOverride?: string;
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
  /** true = o modelo pediu handoff ([HANDOFF]) — o caller muda o status. */
  handoff: boolean;
};

// 3 rodadas: o fluxo de agendamento (consultar slots → reservar →
// reofertar após falha) cabe; com 2 a reoferta era cortada pelo round final
// sem tools. Custo extra é raro (só quando o modelo usa tools).
const MAX_TOOL_ROUNDS = 3;
const MAX_TOOLS_PER_ROUND = 4;
const HANDOFF_MARKER = '[HANDOFF]';

function providerDefaultModel(provider: AiChatProvider): string {
  return provider.name === 'deepseek' ? 'deepseek-chat' : 'gpt-4o-mini';
}

function addUsage(
  total: NonNullable<AgentTurnResult['usage']>,
  add: NonNullable<AgentTurnResult['usage']>,
): NonNullable<AgentTurnResult['usage']> {
  return {
    promptTokens: total.promptTokens + add.promptTokens,
    completionTokens: total.completionTokens + add.completionTokens,
    totalTokens: total.totalTokens + add.totalTokens,
  };
}

function fallbackResult(
  lastUserMessage: string,
  agentName: string,
  error: unknown,
): AgentTurnResult {
  return {
    content: generateAgentFallbackReply(lastUserMessage, agentName),
    model: null,
    usage: null,
    degraded: true,
    errorMessage: error instanceof Error ? error.message : String(error),
    handoff: false,
  };
}

export async function runAgentTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
  const {
    agent,
    tenantName,
    history,
    tools,
    memoryBlock,
    handoff: handoffEnabled,
    companyDataUnavailable,
    companyProfile,
    systemPromptOverride,
  } = input;
  const systemPrompt =
    systemPromptOverride ??
    buildAgentSystemPrompt(agent, tenantName, {
      ...(memoryBlock ? { memoryBlock } : {}),
      ...(tools ? { toolsEnabled: true } : {}),
      ...(handoffEnabled ? { handoffEnabled: true } : {}),
      ...(companyDataUnavailable ? { companyDataUnavailable: true } : {}),
      ...(companyProfile ? { companyProfile } : {}),
    });
  const lastUserMessage = [...history].reverse().find((m) => m.role === 'user')?.content ?? '';

  let provider: AiChatProvider;
  try {
    provider = await getAiProvider();
  } catch (error) {
    return fallbackResult(lastUserMessage, agent.name, error);
  }

  // exactOptionalPropertyTypes: só envia as opções que o agente define.
  const modelOptions = {
    ...(agent.model ? { model: agent.model } : {}),
    ...(agent.temperature !== null && agent.temperature !== undefined
      ? { temperature: agent.temperature }
      : {}),
  };
  const resolvedModel = agent.model ?? (process.env.AI_MODEL || providerDefaultModel(provider));

  const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt }, ...history];

  try {
    let usage: NonNullable<AgentTurnResult['usage']> = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    };

    let current = await provider.chatCompletion({
      messages,
      ...modelOptions,
      ...(tools ? { tools: tools.definitions } : {}),
    });
    usage = addUsage(usage, current.usage);

    // Loop de tools (máx 3 rodadas, máx 4/rodada) — o mesmo desenho do
    // projeto de referência. Falha de UMA tool vira {erro} ao modelo (o
    // executor nunca lança); falha de PROVIDER derruba para o fallback.
    let rounds = 0;
    while (current.toolCalls?.length && rounds < MAX_TOOL_ROUNDS) {
      rounds += 1;
      const calls = current.toolCalls.slice(0, MAX_TOOLS_PER_ROUND);

      // Wire-format: content '' quando o modelo devolve só tool_calls
      // (exigência das APIs OpenAI-compatible).
      messages.push({
        role: 'assistant',
        content: current.content || '',
        tool_calls: calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
        })),
      });

      for (const call of calls) {
        const result = tools ? await tools.execute(call.name, call.arguments) : '{}';
        messages.push({ role: 'tool', content: result, tool_call_id: call.id });
      }

      current = await provider.chatCompletion({
        messages,
        ...modelOptions,
        ...(tools ? { tools: tools.definitions } : {}),
      });
      usage = addUsage(usage, current.usage);
    }

    // Rodadas esgotadas ainda pedindo tools → chamada final SEM tools para
    // forçar resposta textual com os dados já consultados.
    if (current.toolCalls?.length && rounds >= MAX_TOOL_ROUNDS) {
      current = await provider.chatCompletion({ messages, ...modelOptions });
      usage = addUsage(usage, current.usage);
    }

    let content = current.content;
    let handoff = false;
    if (handoffEnabled && content.includes(HANDOFF_MARKER)) {
      handoff = true;
      // Remove todos os resíduos do marcador; texto restante é enviado
      // junto — vazio fica por conta do caller (mensagem padrão de handoff).
      content = content.split(HANDOFF_MARKER).join('').trim();
    }

    if (!content && !handoff) {
      return fallbackResult(
        lastUserMessage,
        agent.name,
        new Error('A API retornou resposta sem texto'),
      );
    }

    return {
      content,
      model: resolvedModel,
      usage,
      degraded: false,
      errorMessage: null,
      handoff,
    };
  } catch (error) {
    // Fallback honesto: acolhe, avisa a indisponibilidade e sugere contato.
    return fallbackResult(lastUserMessage, agent.name, error);
  }
}
