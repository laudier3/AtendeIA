/**
 * Unit da configuração automática do webhook (Fase 7): fetch SEMPRE
 * mockado — nenhum teste encosta em graph.facebook.com. Contrato:
 * POST /{app_id}/subscriptions com callback_url + verify_token e depois
 * POST /{waba_id}/subscribed_apps, ambos com o app token id|secret; erro
 * da Meta (que ecoa o token) sai SANITIZADO — o secret nunca aparece;
 * sem as envs do app, lança honesto (o caller trata como não-fatal).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WhatsAppGraphApiError } from './graph';
import { configureWebhookAutomatically, metaAppCredentials } from './meta-app';

const INPUT = {
  wabaId: '102289599326934',
  callbackUrl: 'https://smartatende.exemplo.com/api/webhooks/whatsapp/abc-123',
  verifyToken: 'vt-gerado-no-servidor',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  // O Vitest injeta as envs do .env de dev — o contrato "sem envs" é por
  // teste, nunca do ambiente de quem roda.
  delete process.env.WHATSAPP_APP_ID;
  delete process.env.WHATSAPP_APP_SECRET;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.WHATSAPP_APP_ID;
  delete process.env.WHATSAPP_APP_SECRET;
});

describe('metaAppCredentials', () => {
  it('sem envs → null (UI esconde o checkbox automático)', () => {
    expect(metaAppCredentials()).toBeNull();
  });

  it('com as duas envs → devolve o par', () => {
    process.env.WHATSAPP_APP_ID = '111222333';
    process.env.WHATSAPP_APP_SECRET = 'appsecret';
    expect(metaAppCredentials()).toEqual({ appId: '111222333', appSecret: 'appsecret' });
  });
});

describe('configureWebhookAutomatically', () => {
  it('sem credenciais do app → lança (o caller segue com o passo manual)', async () => {
    await expect(configureWebhookAutomatically(INPUT)).rejects.toMatchObject({ status: 0 });
  });

  it('configura o webhook e inscreve o app no WABA com o app token id|secret', async () => {
    process.env.WHATSAPP_APP_ID = '111222333';
    process.env.WHATSAPP_APP_SECRET = 'appsecret';

    const calls: { url: string; auth: string | null; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null,
          body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null,
        });
        return jsonResponse({ success: true });
      }),
    );

    await configureWebhookAutomatically(INPUT);

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe('https://graph.facebook.com/v23.0/111222333/subscriptions');
    expect(calls[0]?.auth).toBe('Bearer 111222333|appsecret');
    expect(calls[0]?.body).toEqual({
      object: 'whatsapp_business_account',
      callback_url: INPUT.callbackUrl,
      verify_token: INPUT.verifyToken,
      fields: 'messages,message_deliveries,message_reads',
      include_values: 'true',
    });
    expect(calls[1]?.url).toBe(`https://graph.facebook.com/v23.0/${INPUT.wabaId}/subscribed_apps`);
    expect(calls[1]?.auth).toBe('Bearer 111222333|appsecret');
  });

  it('erro da Meta ecoando o app token → mensagem sanitizada, sem o secret', async () => {
    process.env.WHATSAPP_APP_ID = '111222333';
    process.env.WHATSAPP_APP_SECRET = 'appsecret';

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { message: 'Invalid token: 111222333|appsecret' } }, 400),
      ),
    );

    const promise = configureWebhookAutomatically(INPUT);
    await expect(promise).rejects.toBeInstanceOf(WhatsAppGraphApiError);
    try {
      await promise;
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain('appsecret');
      expect(message).toContain('[token]');
    }
  });
});
