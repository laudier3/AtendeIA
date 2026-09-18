// ─── Abstração de provider de IA (spec §9) ───────────────────────
// Interface única de chat + factory com import() lazy — a mesma técnica
// do projeto de referência (whatsapp/provider.ts): quem consome depende
// só da interface; a implementação (OpenAI/DeepSeek, ambas OpenAI-
// compatible) é resolvida por configuração. DeepSeek é o provider padrão
// do projeto (decisão do usuário); OpenAI fica selecionável via
// AI_PROVIDER=openai.

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  // Tool calling (wire-format da API OpenAI-compatible): o assistente pode
  // pedir ferramentas e a resposta delas volta como role: 'tool'.
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface ChatToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatCompletionOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  messages: ChatMessage[];
  tools?: ChatToolDefinition[];
  timeoutMs?: number;
}

export interface ChatCompletionResponse {
  content: string;
  toolCalls?: ChatToolCall[];
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
}

export interface AiChatProvider {
  /** Identificador do provider (openai | deepseek). */
  name: string;
  /** Uma chamada de chat completions com timeout e erros mapeados. */
  chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResponse>;
}

export type AiProviderName = 'openai' | 'deepseek';

/** Resolve o provider ativo pela env AI_PROVIDER (default: deepseek). */
export function resolveAiProvider(): AiProviderName {
  const name = process.env.AI_PROVIDER;
  if (name === 'openai') return 'openai';
  return 'deepseek';
}

/** Factory com import() lazy — o consumidor nunca carrega o que não usa. */
export async function getAiProvider(): Promise<AiChatProvider> {
  const name = resolveAiProvider();
  const { createOpenAiProvider, createDeepSeekProvider } =
    await import('@/lib/ai/openai-compatible');
  return name === 'deepseek' ? createDeepSeekProvider() : createOpenAiProvider();
}
