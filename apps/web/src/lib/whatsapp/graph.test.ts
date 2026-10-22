/**
 * Unit do cliente Graph API (Fase 4): fetch SEMPRE mockado — nenhum teste
 * encosta em graph.facebook.com. Cobre o contrato de segurança do módulo:
 * o token real NUNCA aparece na mensagem de erro (a Meta ecoa o token em
 * 401 e o worker loga o erro sanitizado), sucesso devolve o messageId e
 * falhas mapeiam status honestos.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  debugAccessToken,
  sendWhatsAppImageMessage,
  sendWhatsAppTemplateMessage,
  sendWhatsAppTextMessage,
  WhatsAppGraphApiError,
  WHATSAPP_GRAPH_VERSION,
} from './graph';

const TOKEN = 'EAAG-token-secreto-teste';
const INPUT = {
  accessToken: TOKEN,
  phoneNumberId: '5511999990000',
  to: '5511900000000',
  body: 'Olá!',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sendWhatsAppTextMessage', () => {
  it('401 da Meta ecoando o token → erro sanitizado sem o token real', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/5511999990000/messages`,
      );
      return jsonResponse({ error: { message: `Malformed access token ${TOKEN}` } }, 401);
    });
    vi.stubGlobal('fetch', fetchMock);

    const promise = sendWhatsAppTextMessage(INPUT);
    await expect(promise).rejects.toMatchObject({ status: 401 });
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(WhatsAppGraphApiError);
      expect((error as Error).message).not.toContain(TOKEN);
      expect((error as Error).message).toContain('[token]');
    }
  });

  it('sucesso devolve o id da mensagem da Meta', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ messages: [{ id: 'wamid_ok_1' }] })),
    );

    await expect(sendWhatsAppTextMessage(INPUT)).resolves.toEqual({ messageId: 'wamid_ok_1' });
  });

  it('500 com mensagem genérica da Meta → status preservado, detalhe curto', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'Serviço indisponível' } }, 500)),
    );

    await expect(sendWhatsAppTextMessage(INPUT)).rejects.toMatchObject({
      status: 500,
      message: 'Erro do servidor da Meta. (Serviço indisponível)',
    });
  });

  it('resposta 200 sem messages → 502 honesto', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({})),
    );

    await expect(sendWhatsAppTextMessage(INPUT)).rejects.toMatchObject({
      status: 502,
      message: 'Resposta do Graph sem id de mensagem.',
    });
  });

  it('falha de rede → status 0, sem vazar o token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
    );

    await expect(sendWhatsAppTextMessage(INPUT)).rejects.toMatchObject({
      status: 0,
      message: 'Falha de rede ao enviar mensagem no Graph.',
    });
  });
});

describe('debugAccessToken (Fase 9 — expiração do token)', () => {
  const INPUT_TOKEN = 'EAAG-token-input-teste';
  const INSPECT_TOKEN = '123456789|secret-app';

  it('expires_at em segundos → devolve ms (token long-lived do OAuth)', async () => {
    const expiresSeconds = Math.floor(Date.now() / 1000) + 5_184_000; // ~60 dias
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe(
        `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/debug_token?input_token=${encodeURIComponent(INPUT_TOKEN)}`,
      );
      return jsonResponse({ data: { expires_at: expiresSeconds } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(debugAccessToken(INPUT_TOKEN, INSPECT_TOKEN)).resolves.toEqual({
      expiresAt: expiresSeconds * 1000,
    });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: { Authorization: `Bearer ${INSPECT_TOKEN}` },
    });
  });

  it('expires_at 0 (system user: nunca expira) → null', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ data: { expires_at: 0 } })),
    );

    await expect(debugAccessToken(INPUT_TOKEN, INSPECT_TOKEN)).resolves.toEqual({
      expiresAt: null,
    });
  });

  it('data sem expires_at → null (nunca inventamos data)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ data: { app_id: '123' } })),
    );

    await expect(debugAccessToken(INPUT_TOKEN, INSPECT_TOKEN)).resolves.toEqual({
      expiresAt: null,
    });
  });

  it('erro 400 ecoando o input_token → mensagem sanitizada sem o token real', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { message: `Invalid OAuth access token ${INPUT_TOKEN}` } }, 400),
      ),
    );

    const promise = debugAccessToken(INPUT_TOKEN, INSPECT_TOKEN);
    await expect(promise).rejects.toMatchObject({ status: 400 });
    try {
      await promise;
    } catch (error) {
      expect(error).toBeInstanceOf(WhatsAppGraphApiError);
      expect((error as Error).message).not.toContain(INPUT_TOKEN);
      expect((error as Error).message).toContain('[token]');
    }
  });

  it('falha de rede → status 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('fetch failed'))),
    );

    await expect(debugAccessToken(INPUT_TOKEN, INSPECT_TOKEN)).rejects.toMatchObject({
      status: 0,
      message: 'Falha de rede ao consultar o token na Meta.',
    });
  });
});

describe('sendWhatsAppImageMessage', () => {
  it('envia type image com link e caption (body exato)', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        messaging_product: 'whatsapp',
        to: INPUT.to,
        type: 'image',
        image: { link: 'https://cdn.loja.invalid/tenis.jpg', caption: '🔥 Oferta' },
      });
      return jsonResponse({ messages: [{ id: 'wamid_img_1' }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      sendWhatsAppImageMessage({
        accessToken: TOKEN,
        phoneNumberId: INPUT.phoneNumberId,
        to: INPUT.to,
        imageUrl: 'https://cdn.loja.invalid/tenis.jpg',
        caption: '🔥 Oferta',
      }),
    ).resolves.toEqual({ messageId: 'wamid_img_1' });
  });

  it('sem caption → image sem o campo caption', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        messaging_product: 'whatsapp',
        to: INPUT.to,
        type: 'image',
        image: { link: 'https://cdn.loja.invalid/tenis.jpg' },
      });
      return jsonResponse({ messages: [{ id: 'wamid_img_2' }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      sendWhatsAppImageMessage({
        accessToken: TOKEN,
        phoneNumberId: INPUT.phoneNumberId,
        to: INPUT.to,
        imageUrl: 'https://cdn.loja.invalid/tenis.jpg',
      }),
    ).resolves.toEqual({ messageId: 'wamid_img_2' });
  });

  it('erro da Meta → status preservado com detalhe sanitizado', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'URL inválida' } }, 400)),
    );

    await expect(
      sendWhatsAppImageMessage({
        accessToken: TOKEN,
        phoneNumberId: INPUT.phoneNumberId,
        to: INPUT.to,
        imageUrl: 'https://cdn.loja.invalid/tenis.jpg',
      }),
    ).rejects.toMatchObject({ status: 400, message: 'Falha no envio do WhatsApp. (URL inválida)' });
  });
});

describe('sendWhatsAppTemplateMessage', () => {
  it('envia template com body param único {{1}} e language code (body exato)', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        messaging_product: 'whatsapp',
        to: INPUT.to,
        type: 'template',
        template: {
          name: 'oferta_do_dia',
          language: { code: 'pt_BR' },
          components: [{ type: 'body', parameters: [{ type: 'text', text: 'Texto completo' }] }],
        },
      });
      return jsonResponse({ messages: [{ id: 'wamid_tpl_1' }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      sendWhatsAppTemplateMessage({
        accessToken: TOKEN,
        phoneNumberId: INPUT.phoneNumberId,
        to: INPUT.to,
        templateName: 'oferta_do_dia',
        languageCode: 'pt_BR',
        bodyText: 'Texto completo',
      }),
    ).resolves.toEqual({ messageId: 'wamid_tpl_1' });
  });

  it('template não aprovado (400) → erro honesto com o detalhe da Meta', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { message: 'Template name is not available' } }, 400),
      ),
    );

    await expect(
      sendWhatsAppTemplateMessage({
        accessToken: TOKEN,
        phoneNumberId: INPUT.phoneNumberId,
        to: INPUT.to,
        templateName: 'oferta_do_dia',
        languageCode: 'pt_BR',
        bodyText: 'Texto',
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Falha no envio do WhatsApp. (Template name is not available)',
    });
  });
});

describe('código numérico do erro da Meta (contrato do worker)', () => {
  it('error.code presente → code exposto (classificação sem parsear mensagem)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { code: 131047, message: 'Recipient out of window' } }, 400),
      ),
    );

    try {
      await sendWhatsAppTextMessage(INPUT);
      expect.unreachable('deveria lançar');
    } catch (error) {
      expect(error).toBeInstanceOf(WhatsAppGraphApiError);
      expect((error as WhatsAppGraphApiError).code).toBe(131047);
    }
  });

  it('código só no texto "(#131030) …" → extraído por fallback (payload sem error.code)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { error: { message: '(#131030) Recipient phone number not in allowed list' } },
          400,
        ),
      ),
    );

    try {
      await sendWhatsAppTextMessage(INPUT);
      expect.unreachable('deveria lançar');
    } catch (error) {
      expect(error).toBeInstanceOf(WhatsAppGraphApiError);
      expect((error as WhatsAppGraphApiError).code).toBe(131030);
    }
  });

  it('sem código em lugar nenhum → code null (erro sistêmico honesto)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'Serviço indisponível' } }, 500)),
    );

    try {
      await sendWhatsAppTextMessage(INPUT);
      expect.unreachable('deveria lançar');
    } catch (error) {
      expect(error).toBeInstanceOf(WhatsAppGraphApiError);
      expect((error as WhatsAppGraphApiError).code).toBeNull();
    }
  });
});

// ─── Classificação de erros do Graph (contrato do envio de campanhas) ──
// isDefinitiveConnectionError: conexão quebrada (WABA id inexistente,
// token sem permissão) é PULADA na pré-validação e no envio; erro de
// infra é retryável. O incidente real de produção (400/100 com WABA id
// errado matando a campanha com FALHA_INTERNA) depende desta
// classificação.
import { isDefinitiveConnectionError } from './graph';

function error(status: number, code: number | null): WhatsAppGraphApiError {
  return new WhatsAppGraphApiError(status, 'detalhe sanitizado', code);
}

describe('isDefinitiveConnectionError', () => {
  it('400/100 (objeto não existe — WABA id errado) é definitivo', () => {
    expect(isDefinitiveConnectionError(error(400, 100))).toBe(true);
  });

  it('400 sem code é definitivo (payload inesperado)', () => {
    expect(isDefinitiveConnectionError(error(400, null))).toBe(true);
  });

  it('401 (token inválido/expirado) é definitivo', () => {
    expect(isDefinitiveConnectionError(error(401, 190))).toBe(true);
  });

  it('403 (sem permissão) e 404 (recurso inexistente) são definitivos', () => {
    expect(isDefinitiveConnectionError(error(403, 200))).toBe(true);
    expect(isDefinitiveConnectionError(error(404, 803))).toBe(true);
  });

  it('throttling da Meta (400/80004 e 400/4) é INFRA — retryável', () => {
    expect(isDefinitiveConnectionError(error(400, 80004))).toBe(false);
    expect(isDefinitiveConnectionError(error(400, 4))).toBe(false);
    expect(isDefinitiveConnectionError(error(400, 17))).toBe(false);
    expect(isDefinitiveConnectionError(error(400, 613))).toBe(false);
  });

  it('429, 5xx, 408 (timeout) e 0 (rede) são INFRA — retryáveis', () => {
    expect(isDefinitiveConnectionError(error(429, null))).toBe(false);
    expect(isDefinitiveConnectionError(error(500, 1))).toBe(false);
    expect(isDefinitiveConnectionError(error(503, null))).toBe(false);
    expect(isDefinitiveConnectionError(error(408, null))).toBe(false);
    expect(isDefinitiveConnectionError(error(0, null))).toBe(false);
  });
});
