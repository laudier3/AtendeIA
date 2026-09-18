/**
 * Unit do OAuth "Entrar com Facebook" (Fase 9): fetch SEMPRE mockado —
 * nenhum teste encosta em graph.facebook.com. Contrato: URL do dialog
 * exata, state CSRF criptografado com expiração, troca de code via POST
 * form-urlencoded com erros SANITIZADOS (code/client_secret/token nunca
 * em mensagem), long-lived e payload do cookie do picker (cap de 10
 * números, falha-fechada no decrypt, fonte de verdade no resolve).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decryptSecret } from './crypto';
import type { DiscoveredWhatsAppNumber } from './discovery';
import {
  buildMetaOAuthUrl,
  capOAuthNumbers,
  createOAuthState,
  decryptOAuthPayload,
  encryptOAuthPayload,
  exchangeCodeForAccessToken,
  exchangeForLongLivedToken,
  resolveOAuthNumber,
  verifyOAuthState,
  OAUTH_COOKIE_TTL_MS,
  type OAuthPayload,
} from './oauth';
import { WhatsAppGraphApiError } from './graph';

const SECRET = 'auth-secret-de-teste';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function number(id: string, name: string | null = null): DiscoveredWhatsAppNumber {
  return {
    phoneNumberId: id,
    businessAccountId: '102289599326934',
    displayName: name,
    displayPhoneNumber: '5511999990000',
  };
}

/**
 * Adultera o tag do GCM (`v1:iv.TAG.cipher`): append de char no fim NÃO
 * invalida (o decoder base64 descarta o char pendurado) — mexer no meio
 * do tag garante falha de autenticação.
 */
function tamper(encoded: string): string {
  const parts = encoded.split('.');
  const tag = parts[2] ?? '';
  const middle = Math.floor(tag.length / 2);
  const flipped = tag.slice(0, middle) + (tag[middle] === 'a' ? 'b' : 'a') + tag.slice(middle + 1);
  return `${parts[0]}.${parts[1]}.${flipped}.${parts[3]}`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildMetaOAuthUrl', () => {
  it('monta o dialog exato com scopes, state e redirect_uri encodados', () => {
    const url = buildMetaOAuthUrl({
      appId: '111222333',
      redirectUri: 'https://smartatende.exemplo.com/api/whatsapp/oauth/callback',
      state: 'estado-encriptado',
    });

    expect(url.startsWith('https://www.facebook.com/v23.0/dialog/oauth?')).toBe(true);
    const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
    expect(params.get('client_id')).toBe('111222333');
    expect(params.get('redirect_uri')).toBe(
      'https://smartatende.exemplo.com/api/whatsapp/oauth/callback',
    );
    expect(params.get('state')).toBe('estado-encriptado');
    expect(params.get('scope')).toBe(
      'whatsapp_business_management,whatsapp_business_messaging,business_management',
    );
    expect(params.get('response_type')).toBe('code');
  });
});

describe('state CSRF', () => {
  it('roundtrip válido dentro da janela de 10 min', () => {
    const now = 1_000_000;
    const state = createOAuthState(SECRET, now);
    expect(state).not.toContain(SECRET);
    expect(verifyOAuthState(state, SECRET, now + 1)).toBe(true);
    expect(verifyOAuthState(state, SECRET, now + 9 * 60_000)).toBe(true);
  });

  it('expirado → false', () => {
    const now = 1_000_000;
    const state = createOAuthState(SECRET, now);
    expect(verifyOAuthState(state, SECRET, now + 10 * 60_001)).toBe(false);
  });

  it('adulterado, malformado ou com secret errado → false', () => {
    const state = createOAuthState(SECRET, 1_000_000);
    expect(verifyOAuthState(tamper(state), SECRET, 1_000_001)).toBe(false);
    expect(verifyOAuthState('lixo', SECRET, 1_000_001)).toBe(false);
    expect(verifyOAuthState(state, 'outro-secret', 1_000_001)).toBe(false);
  });
});

describe('exchangeCodeForAccessToken', () => {
  it('POST form-urlencoded com os 4 campos e parseia o access_token', async () => {
    const calls: {
      url: string;
      method: string;
      contentType: string | null;
      body: string | null;
    }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? 'GET',
          contentType:
            (init?.headers as Record<string, string> | undefined)?.['Content-Type'] ?? null,
          body: typeof init?.body === 'string' ? init.body : null,
        });
        return jsonResponse({ access_token: 'EAAG-token-do-cliente', token_type: 'bearer' });
      }),
    );

    const result = await exchangeCodeForAccessToken({
      code: 'codigo-da-meta',
      redirectUri: 'https://smartatende.exemplo.com/api/whatsapp/oauth/callback',
      appId: '111222333',
      appSecret: 'appsecret',
    });

    expect(result.accessToken).toBe('EAAG-token-do-cliente');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://graph.facebook.com/v23.0/oauth/access_token');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.contentType).toBe('application/x-www-form-urlencoded');
    const body = new URLSearchParams(calls[0]?.body ?? '');
    expect(body.get('client_id')).toBe('111222333');
    expect(body.get('client_secret')).toBe('appsecret');
    expect(body.get('code')).toBe('codigo-da-meta');
    expect(body.get('redirect_uri')).toBe(
      'https://smartatende.exemplo.com/api/whatsapp/oauth/callback',
    );
  });

  it('erro da Meta ecoando code/secret → mensagem sanitizada', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { message: 'Invalid code: codigo-da-meta secret appsecret' } }, 400),
      ),
    );

    const promise = exchangeCodeForAccessToken({
      code: 'codigo-da-meta',
      redirectUri: 'https://smartatende.exemplo.com/api/whatsapp/oauth/callback',
      appId: '111222333',
      appSecret: 'appsecret',
    });
    await expect(promise).rejects.toBeInstanceOf(WhatsAppGraphApiError);
    try {
      await promise;
    } catch (error) {
      const apiError = error as WhatsAppGraphApiError;
      expect(apiError.status).toBe(400);
      expect(apiError.message).not.toContain('codigo-da-meta');
      expect(apiError.message).not.toContain('appsecret');
      expect(apiError.message).toContain('[code]');
      expect(apiError.message).toContain('[secret]');
    }
  });

  it('timeout → status 408; rede fora → status 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      }),
    );
    const base = { redirectUri: 'https://a.b/c', appId: '1', appSecret: 's' };
    try {
      await exchangeCodeForAccessToken({ ...base, code: 'c1' });
    } catch (error) {
      expect((error as WhatsAppGraphApiError).status).toBe(408);
    }

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    try {
      await exchangeCodeForAccessToken({ ...base, code: 'c2' });
    } catch (error) {
      expect((error as WhatsAppGraphApiError).status).toBe(0);
    }
  });
});

describe('exchangeForLongLivedToken', () => {
  it('troca o token curto pelo long-lived via fb_exchange_token', async () => {
    const calls: { url: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push({ url: String(input) });
        return jsonResponse({ access_token: 'EAAG-token-60-dias' });
      }),
    );

    const result = await exchangeForLongLivedToken({
      accessToken: 'EAAG-token-curto',
      appId: '111222333',
      appSecret: 'appsecret',
    });

    expect(result.accessToken).toBe('EAAG-token-60-dias');
    const params = new URLSearchParams(calls[0]?.url.slice(calls[0]?.url.indexOf('?') ?? 0));
    expect(params.get('grant_type')).toBe('fb_exchange_token');
    expect(params.get('client_id')).toBe('111222333');
    expect(params.get('client_secret')).toBe('appsecret');
    expect(params.get('fb_exchange_token')).toBe('EAAG-token-curto');
  });

  it('erro da Meta ecoando o token → sanitizado ([token])', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'Invalid token: EAAG123456789' } }, 400)),
    );

    const promise = exchangeForLongLivedToken({
      accessToken: 'EAAG123456789',
      appId: '111222333',
      appSecret: 'appsecret',
    });
    await expect(promise).rejects.toBeInstanceOf(WhatsAppGraphApiError);
    try {
      await promise;
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain('EAAG123456789');
      expect(message).toContain('[token]');
    }
  });
});

describe('payload do cookie do picker', () => {
  const payload = (exp: number): OAuthPayload => ({
    accessToken: 'EAAG-token-long-lived',
    exp,
    numbers: [number('55119876543210', 'A Loja')],
  });

  it('roundtrip encriptado; expirado ou adulterado → null', () => {
    const future = payload(Date.now() + OAUTH_COOKIE_TTL_MS);
    const encoded = encryptOAuthPayload(future, SECRET);
    expect(encoded).not.toContain('EAAG');

    const decoded = decryptOAuthPayload(encoded, SECRET);
    expect(decoded?.accessToken).toBe('EAAG-token-long-lived');
    expect(decoded?.numbers[0]?.displayName).toBe('A Loja');

    expect(decryptOAuthPayload(encoded, SECRET, Date.now() + OAUTH_COOKIE_TTL_MS + 1)).toBeNull();
    expect(decryptOAuthPayload(tamper(encoded), SECRET)).toBeNull();
    expect(decryptOAuthPayload('lixo', SECRET)).toBeNull();
  });

  it('capOAuthNumbers limita a 10 e trima displayName em 60 chars', () => {
    const many = Array.from({ length: 50 }, (_, index) =>
      number(`55119${String(index).padStart(8, '0')}`, 'x'.repeat(120)),
    );
    const capped = capOAuthNumbers(many);
    expect(capped).toHaveLength(10);
    expect(capped[0]?.displayName).toHaveLength(60);
    expect(capped[0]?.displayName).toBe('x'.repeat(60));

    const short = capOAuthNumbers([number('55119876543210', 'A Loja')]);
    expect(short[0]?.displayName).toBe('A Loja');
  });

  it('resolveOAuthNumber só aceita id presente no payload', () => {
    const decoded = payload(Date.now() + OAUTH_COOKIE_TTL_MS);
    expect(resolveOAuthNumber(decoded, '55119876543210')?.displayName).toBe('A Loja');
    expect(resolveOAuthNumber(decoded, '99999999999999')).toBeNull();
  });
});

describe('integridade criptográfica', () => {
  it('o state encriptado usa o formato v1 do crypto.ts', () => {
    const state = createOAuthState(SECRET, 1_000_000);
    expect(state.startsWith('v1.')).toBe(true);
    const plain = decryptSecret(state, SECRET);
    expect(JSON.parse(plain ?? '{}')).toMatchObject({ exp: expect.any(Number) });
  });
});
