// ─── Cliente HTTP puro para APIs OpenAI-compatible ──────────────
// Sem SDK: fetch com AbortController (timeout), mapeamento de erros por
// status, tool_calls em wire-format e tokens de uso — a mesma técnica do
// cliente do projeto de referência. Suporta OpenAI e DeepSeek (mesma
// superfície); segredos vêm só de variáveis de ambiente do servidor.

import type {
  AiChatProvider,
  ChatCompletionOptions,
  ChatCompletionResponse,
  ChatToolCall,
} from '@/lib/ai/provider';

interface ProviderConfig {
  name: string;
  baseUrl: string;
  apiKeyEnv: string;
  defaultModel: string;
}

// Defaults fixos por provider (avaliados aqui, no import): AI_MODEL é um
// override GLOBAL resolvido em runtime — capturá-lo no import faria o
// modelo do deepseek vazar para o default do openai.
const OPENAI_CONFIG: ProviderConfig = {
  name: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKeyEnv: 'OPENAI_API_KEY',
  defaultModel: 'gpt-4o-mini',
};

const DEEPSEEK_CONFIG: ProviderConfig = {
  name: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKeyEnv: 'DEEPSEEK_API_KEY',
  defaultModel: 'deepseek-chat',
};

const DEFAULT_TIMEOUT_MS = 15000;

function createOpenAiCompatibleProvider(config: ProviderConfig): AiChatProvider {
  return {
    name: config.name,
    async chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResponse> {
      const apiKey = process.env[config.apiKeyEnv];
      if (!apiKey) {
        throw new Error(`${config.apiKeyEnv} não configurada no servidor`);
      }

      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(`${config.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: options.model || process.env.AI_MODEL || config.defaultModel,
            temperature: options.temperature ?? 0.7,
            max_tokens: options.maxTokens ?? 2048,
            messages: options.messages,
            ...(options.tools?.length ? { tools: options.tools } : {}),
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
          const detail = err.error?.message || `erro HTTP ${res.status}`;
          if (res.status === 401) throw new Error(`Chave da API inválida (401)`);
          if (res.status === 402) throw new Error(`Saldo insuficiente na API (402)`);
          if (res.status === 429) throw new Error(`Limite de requisições da API atingido (429)`);
          if (res.status >= 500) throw new Error(`Servidor da API indisponível (${res.status})`);
          throw new Error(detail);
        }

        const json = (await res.json()) as {
          choices?: Array<{
            message?: {
              content?: string | null;
              tool_calls?: Array<{
                id?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };

        const message = json.choices?.[0]?.message;
        if (!message || (!message.content && !message.tool_calls?.length)) {
          throw new Error('A API retornou uma resposta vazia');
        }

        const toolCalls: ChatToolCall[] = (message.tool_calls ?? []).map((tc) => ({
          id: String(tc.id ?? ''),
          name: String(tc.function?.name ?? ''),
          arguments: (() => {
            try {
              return JSON.parse(tc.function?.arguments ?? '{}') as Record<string, unknown>;
            } catch {
              return {};
            }
          })(),
        }));

        return {
          content: message.content ?? '',
          ...(toolCalls.length ? { toolCalls } : {}),
          usage: {
            promptTokens: json.usage?.prompt_tokens ?? 0,
            completionTokens: json.usage?.completion_tokens ?? 0,
            totalTokens: json.usage?.total_tokens ?? 0,
          },
        };
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw new Error(`A API excedeu o tempo limite de ${timeoutMs / 1000}s`);
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createOpenAiProvider(): AiChatProvider {
  return createOpenAiCompatibleProvider(OPENAI_CONFIG);
}

export function createDeepSeekProvider(): AiChatProvider {
  return createOpenAiCompatibleProvider(DEEPSEEK_CONFIG);
}
