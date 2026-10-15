/**
 * Unit do cliente da Evolution API (Fase Evolution): contrato HTTP puro —
 * URLs sem barras duplas, header `apikey` SEMPRE (Content-Type só com
 * body), métodos/verbos certos por endpoint, timeout explícito (408),
 * erro de rede (status 0) e SANITIZAÇÃO do erro do provedor (a apikey
 * nunca volta na mensagem — vira [apikey]). Sem banco/rede real: fetch
 * stubado por URL, padrão do graph.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  evolutionCreateInstance,
  evolutionDeleteInstance,
  evolutionFetchQrCode,
  EvolutionApiError,
  evolutionLogoutInstance,
  evolutionRequest,
  evolutionSendText,
  evolutionSetInstanceWebhook,
} from '@/lib/evolution/evolution-client';

const BASE = 'https://evolution.test.local';
const APIKEY = 'global-apikey-super-secreta';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fetchCall(mock: ReturnType<typeof vi.fn>, index = 0): [string, RequestInit] {
  return mock.mock.calls[index] as [string, RequestInit];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('evolutionRequest', () => {
  it('GET monta a URL sem barras duplas e envia o header apikey', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await evolutionRequest(`${BASE}/`, '/instance/fetchInstances', {
      apikey: APIKEY,
    });

    expect(result).toEqual({ ok: true });
    const [url, init] = fetchCall(fetchMock);
    expect(url).toBe(`${BASE}/instance/fetchInstances`);
    expect(init.method).toBe('GET');
    expect((init.headers as Record<string, string>)['apikey']).toBe(APIKEY);
    expect(init.body).toBeUndefined();
  });

  it('POST envia JSON com Content-Type e 204 vira null', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await evolutionRequest(BASE, '/message/sendText/abc', {
      apikey: APIKEY,
      method: 'POST',
      body: { number: '5511999990000', text: 'oi' },
    });

    expect(result).toBeNull();
    const [, init] = fetchCall(fetchMock);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ number: '5511999990000', text: 'oi' });
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('401 sanitiza o detalhe: a apikey vira [apikey] e o status segue no erro', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ response: { message: [`Chave ${APIKEY} inválida para esta rota`] } }, 401),
      ),
    );

    const error = await evolutionRequest(BASE, '/instance/connect/x', {
      apikey: APIKEY,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(EvolutionApiError);
    expect((error as EvolutionApiError).status).toBe(401);
    expect((error as EvolutionApiError).message).toContain('Chave da Evolution API inválida.');
    expect((error as EvolutionApiError).message).not.toContain(APIKEY);
    expect((error as EvolutionApiError).message).toContain('[apikey]');
  });

  it('extrai o detalhe também do campo error e TRUNCA (sem corpo completo)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'falha'.repeat(500) }, 400)),
    );

    const error = await evolutionRequest(BASE, '/x', { apikey: APIKEY }).catch(
      (caught: unknown) => caught,
    );

    expect((error as EvolutionApiError).status).toBe(400);
    expect((error as EvolutionApiError).message).toContain('Falha na comunicação');
    expect((error as EvolutionApiError).message.length).toBeLessThan(250);
  });

  it('404 e 5xx viram mensagens amigáveis próprias', async () => {
    const seen: Array<{ status: number; message: string }> = [];
    for (const status of [404, 500]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({}, status)),
      );
      const error = (await evolutionRequest(BASE, '/x', { apikey: APIKEY }).catch(
        (caught: unknown) => caught,
      )) as EvolutionApiError;
      seen.push({ status: error.status, message: error.message });
      vi.unstubAllGlobals();
    }

    expect(seen[0]?.message).toContain('Instância não encontrada');
    expect(seen[1]?.message).toContain('Erro do servidor da Evolution API');
  });

  it('timeout aborta com 408 (AbortController de verdade)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError')),
            );
          }),
      ),
    );

    const error = await evolutionRequest(BASE, '/instance/connect/x', {
      apikey: APIKEY,
      timeoutMs: 1,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(EvolutionApiError);
    expect((error as EvolutionApiError).status).toBe(408);
    expect((error as EvolutionApiError).message).toContain('Tempo limite');
  });

  it('falha de rede vira status 0 (nunca o corpo cru)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );

    const error = await evolutionRequest(BASE, '/instance/connect/x', {
      apikey: APIKEY,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(EvolutionApiError);
    expect((error as EvolutionApiError).status).toBe(0);
    expect((error as EvolutionApiError).message).toContain('Falha de rede');
  });
});

describe('endpoints da v2', () => {
  it('create: WHATSAPP-BAILEYS com token próprio e webhook na URL EXATA (segredo no header)', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ instance: { instanceName: 'st-x' } }));
    vi.stubGlobal('fetch', fetchMock);

    await evolutionCreateInstance(BASE, APIKEY, {
      instanceName: 'st-x',
      instanceToken: 'token-da-instancia',
      webhookSecret: 'segredo-do-webhook',
      webhookUrl: 'https://app.test/api/webhooks/evolution/st-x',
    });

    const [url, init] = fetchCall(fetchMock);
    expect(url).toBe(`${BASE}/instance/create`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      instanceName: 'st-x',
      qrcode: true,
      integration: 'WHATSAPP-BAILEYS',
      token: 'token-da-instancia',
      webhook: {
        enabled: true,
        url: 'https://app.test/api/webhooks/evolution/st-x',
        // byEvents FALSE: com true a Evolution real appenda o sufixo do
        // evento na URL (…/connection-update) e a rota única leva 404.
        byEvents: false,
        base64: false,
        headers: { 'X-Smartatende-Webhook-Secret': 'segredo-do-webhook' },
        events: ['QRCODE_UPDATED', 'CONNECTION_UPDATE', 'MESSAGES_UPSERT'],
      },
    });
  });

  it('webhook/set, connect (QR), logout e delete usam o verbo e caminho certos', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(`${String(init?.method ?? 'GET')} ${String(input)}`);
        return new Response(null, { status: 204 });
      }),
    );

    await evolutionSetInstanceWebhook(BASE, APIKEY, {
      instanceName: 'st-x',
      webhookSecret: 's',
      webhookUrl: 'https://app.test/hook',
    });
    await evolutionFetchQrCode(BASE, APIKEY, 'st-x');
    await evolutionLogoutInstance(BASE, APIKEY, 'st-x');
    await evolutionDeleteInstance(BASE, APIKEY, 'st-x');

    expect(calls).toEqual([
      `POST ${BASE}/webhook/set/st-x`,
      `GET ${BASE}/instance/connect/st-x`,
      `DELETE ${BASE}/instance/logout/st-x`,
      `DELETE ${BASE}/instance/delete/st-x`,
    ]);
  });

  it('sendText: POST /message/sendText/{instance} com number/text', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ key: { id: 'MSG123' } }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await evolutionSendText(BASE, APIKEY, {
      instanceName: 'st-x',
      number: '5511999990000',
      text: 'Olá!',
    });

    expect(result).toEqual({ key: { id: 'MSG123' } });
    const [url, init] = fetchCall(fetchMock);
    expect(url).toBe(`${BASE}/message/sendText/st-x`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ number: '5511999990000', text: 'Olá!' });
  });
});
