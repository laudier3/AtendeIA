import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOpenAiProvider } from '@/lib/ai/openai-compatible';
import type { ChatCompletionOptions } from '@/lib/ai/provider';

const ORIGINAL_ENV = { ...process.env };

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function callProvider(
  fetchMock: ReturnType<typeof vi.fn>,
  options: Partial<ChatCompletionOptions> = {},
) {
  vi.stubGlobal('fetch', fetchMock);
  return createOpenAiProvider().chatCompletion({
    messages: [{ role: 'user', content: 'olá' }],
    ...options,
  });
}

beforeEach(() => {
  process.env.OPENAI_API_KEY = 'sk-teste';
  // Determinístico: o default testado é o do provider, não o AI_MODEL do
  // .env da máquina (o override global tem teste próprio abaixo).
  delete process.env.AI_MODEL;
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe('createOpenAiProvider', () => {
  it('falha fechado quando a chave não está configurada', async () => {
    delete process.env.OPENAI_API_KEY;
    await expect(callProvider(vi.fn())).rejects.toThrow('OPENAI_API_KEY');
  });

  it('envia Authorization Bearer, modelo padrão e mensagens', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        choices: [{ message: { content: 'Olá!' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );

    const result = await callProvider(fetchMock);

    const call = fetchMock.mock.calls[0]!;
    const url = call[0];
    const init = call[1] as { headers: Record<string, string>; body: string };
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer sk-teste');
    expect(init.body).toContain('"model":"gpt-4o-mini"');
    expect(init.body).toContain('"messages"');
    expect(result.content).toBe('Olá!');
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    expect(result.toolCalls).toBeUndefined();
  });

  it('aceita modelo customizado do tenant', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { choices: [{ message: { content: 'ok' } }], usage: {} }),
      );
    await callProvider(fetchMock, { model: 'gpt-4o' });
    const init = fetchMock.mock.calls[0]![1] as { body: string };
    expect(init.body).toContain('"model":"gpt-4o"');
  });

  it('AI_MODEL global sobrescreve o default do provider (nunca o modelo do tenant)', async () => {
    process.env.AI_MODEL = 'deepseek-chat';
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { choices: [{ message: { content: 'ok' } }], usage: {} }),
      );
    await callProvider(fetchMock);
    expect((fetchMock.mock.calls[0]![1] as { body: string }).body).toContain(
      '"model":"deepseek-chat"',
    );
    await callProvider(fetchMock, { model: 'gpt-4o' });
    expect((fetchMock.mock.calls[1]![1] as { body: string }).body).toContain('"model":"gpt-4o"');
  });

  it('parseia tool_calls no wire-format', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  function: { name: 'consultar_agenda', arguments: '{"data":"2026-09-02"}' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
      }),
    );

    const result = await callProvider(fetchMock);
    expect(result.content).toBe('');
    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'consultar_agenda', arguments: { data: '2026-09-02' } },
    ]);
  });

  it('tolera arguments inválidos no tool_call ({})', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        choices: [
          {
            message: {
              tool_calls: [{ id: 'call_2', function: { name: 'x', arguments: '{não é json' } }],
            },
          },
        ],
        usage: {},
      }),
    );

    const result = await callProvider(fetchMock);
    expect(result.toolCalls?.[0]?.arguments).toEqual({});
  });

  it('mapeia 401 → chave inválida', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(401, {}));
    await expect(callProvider(fetchMock)).rejects.toThrow('Chave da API inválida');
  });

  it('mapeia 402 → saldo insuficiente', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(402, {}));
    await expect(callProvider(fetchMock)).rejects.toThrow('Saldo insuficiente');
  });

  it('mapeia 429 → limite de requisições', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(429, {}));
    await expect(callProvider(fetchMock)).rejects.toThrow('Limite de requisições');
  });

  it('mapeia 5xx → indisponível', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(502, {}));
    await expect(callProvider(fetchMock)).rejects.toThrow('indisponível');
  });

  it('repassa a mensagem de erro do corpo para outros status', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(400, { error: { message: 'modelo inválido' } }));
    await expect(callProvider(fetchMock)).rejects.toThrow('modelo inválido');
  });

  it('rejeita resposta sem conteúdo nem tool_calls', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { choices: [{ message: { content: null } }], usage: {} }),
      );
    await expect(callProvider(fetchMock)).rejects.toThrow('resposta vazia');
  });

  it('mapeia AbortError (timeout) para mensagem amigável', async () => {
    const abortError = new Error('aborted');
    abortError.name = 'AbortError';
    const fetchMock = vi.fn().mockRejectedValue(abortError);
    await expect(callProvider(fetchMock, { timeoutMs: 10 })).rejects.toThrow('tempo limite');
  });
});
