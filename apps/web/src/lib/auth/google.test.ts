/**
 * Lib do OAuth Google — unidade pura com fetch MOCKADO (nunca
 * accounts.google.com real). Cobre: montagem da URL do dialog, troca do
 * code (sucesso, erro sanitizado, timeout, rede), userinfo (mapeamento,
 * falhas 502/HTTP) e credenciais do servidor.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildGoogleOAuthUrl,
  exchangeCodeForTokens,
  fetchGoogleUserInfo,
  googleOAuthCredentials,
  parseIdTokenPayload,
} from '@/lib/auth/google';

const CODE = 'code-secreto-de-teste';
const SECRET = 'client-secret-de-teste';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('buildGoogleOAuthUrl', () => {
  it('monta o dialog com client_id, redirect_uri, state e scopes OIDC', () => {
    const url = buildGoogleOAuthUrl({
      clientId: 'client-123.apps.googleusercontent.com',
      redirectUri: 'https://exemplo.com/api/auth/google/callback',
      state: 'state-encriptado',
    });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(parsed.searchParams.get('client_id')).toBe('client-123.apps.googleusercontent.com');
    expect(parsed.searchParams.get('redirect_uri')).toBe(
      'https://exemplo.com/api/auth/google/callback',
    );
    expect(parsed.searchParams.get('state')).toBe('state-encriptado');
    expect(parsed.searchParams.get('scope')).toBe('openid email profile');
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.has('prompt')).toBe(false);
  });

  it('força escolha de conta no fluxo de vinculação', () => {
    const url = buildGoogleOAuthUrl({
      clientId: 'c',
      redirectUri: 'https://exemplo.com/cb',
      state: 's',
      promptSelectAccount: true,
    });
    expect(new URL(url).searchParams.get('prompt')).toBe('select_account');
  });
});

describe('exchangeCodeForTokens', () => {
  it('troca o code por tokens (POST form-urlencoded, secret só no corpo)', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe('https://oauth2.googleapis.com/token');
      expect(String(input)).not.toContain(SECRET);
      const body = String(init?.body);
      expect(body).toContain(`client_secret=${encodeURIComponent(SECRET)}`);
      expect(body).toContain(`code=${encodeURIComponent(CODE)}`);
      expect(body).toContain('grant_type=authorization_code');
      return jsonResponse({ access_token: 'ya29.teste', id_token: 'x.y.z' });
    });
    vi.stubGlobal('fetch', fetchMock);

    const tokens = await exchangeCodeForTokens({
      code: CODE,
      redirectUri: 'https://exemplo.com/cb',
      clientId: 'client-123',
      clientSecret: SECRET,
    });
    expect(tokens.accessToken).toBe('ya29.teste');
    expect(tokens.idToken).toBe('x.y.z');
  });

  it('sanitiza o erro do Google: code e secret viram [code]/[secret]', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            error: 'invalid_grant',
            error_description: `O code ${CODE} do client ${SECRET} falhou`,
          },
          400,
        ),
      ),
    );

    const promise = exchangeCodeForTokens({
      code: CODE,
      redirectUri: 'https://exemplo.com/cb',
      clientId: 'client-123',
      clientSecret: SECRET,
    });
    await expect(promise).rejects.toMatchObject({ status: 400 });
    const error = (await promise.catch((e: unknown) => e)) as Error;
    expect(error.message).toContain('[code]');
    expect(error.message).toContain('[secret]');
    expect(error.message).not.toContain(CODE);
    expect(error.message).not.toContain(SECRET);
  });

  it('sem tokens na resposta → erro 502', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({})),
    );

    await expect(
      exchangeCodeForTokens({
        code: CODE,
        redirectUri: 'https://exemplo.com/cb',
        clientId: 'client-123',
        clientSecret: SECRET,
      }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('timeout → 408 e falha de rede → 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(abortError())),
    );
    await expect(
      exchangeCodeForTokens({
        code: CODE,
        redirectUri: 'https://exemplo.com/cb',
        clientId: 'client-123',
        clientSecret: SECRET,
      }),
    ).rejects.toMatchObject({ status: 408 });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('ECONNREFUSED'))),
    );
    await expect(
      exchangeCodeForTokens({
        code: CODE,
        redirectUri: 'https://exemplo.com/cb',
        clientId: 'client-123',
        clientSecret: SECRET,
      }),
    ).rejects.toMatchObject({ status: 0 });
  });
});

describe('fetchGoogleUserInfo', () => {
  it('mapeia sub/email/name/picture com e-mail em minúsculas', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          sub: 'google-sub-123',
          email: 'MARIA@Exemplo.com',
          email_verified: true,
          name: 'Maria Exemplo',
          picture: 'https://lh3.googleusercontent.com/abc',
        }),
      ),
    );

    const info = await fetchGoogleUserInfo('ya29.token');
    expect(info).toEqual({
      sub: 'google-sub-123',
      email: 'maria@exemplo.com',
      emailVerified: true,
      name: 'Maria Exemplo',
      picture: 'https://lh3.googleusercontent.com/abc',
    });
  });

  it('e-mail não verificado vira emailVerified=false (o callback barra)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ sub: 's', email: 'a@b.com', email_verified: false })),
    );
    expect((await fetchGoogleUserInfo('t')).emailVerified).toBe(false);
  });

  it('sem sub ou sem e-mail → 502 (nunca identidade parcial)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ email: 'a@b.com' })),
    );
    await expect(fetchGoogleUserInfo('t')).rejects.toMatchObject({
      status: 502,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ sub: 's' })),
    );
    await expect(fetchGoogleUserInfo('t')).rejects.toMatchObject({
      status: 502,
    });
  });

  it('HTTP de erro do Google → status real propagado', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({}, 401)),
    );
    await expect(fetchGoogleUserInfo('t')).rejects.toMatchObject({
      status: 401,
    });
  });

  it('timeout → 408 e rede → 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(abortError())),
    );
    await expect(fetchGoogleUserInfo('t')).rejects.toMatchObject({
      status: 408,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('ENOTFOUND'))),
    );
    await expect(fetchGoogleUserInfo('t')).rejects.toMatchObject({
      status: 0,
    });
  });
});

describe('parseIdTokenPayload', () => {
  it('decodifica o payload de um JWT bem formado', () => {
    const payload = { sub: 's', email: 'a@b.com' };
    const token = `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
    expect(parseIdTokenPayload(token)).toEqual(payload);
  });

  it('retorna null para entrada malformada', () => {
    expect(parseIdTokenPayload('garbage')).toBeNull();
    expect(parseIdTokenPayload('a.b')).toBeNull();
    expect(
      parseIdTokenPayload(`a.${Buffer.from('{json invalido').toString('base64url')}.c`),
    ).toBeNull();
    expect(parseIdTokenPayload('')).toBeNull();
  });
});

describe('googleOAuthCredentials', () => {
  it('exige as DUAS credenciais (ou nada)', () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', 'client-123');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret-456');
    expect(googleOAuthCredentials()).toEqual({
      clientId: 'client-123',
      clientSecret: 'secret-456',
    });

    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    expect(googleOAuthCredentials()).toBeNull();

    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret-456');
    expect(googleOAuthCredentials()).toBeNull();
  });

  it('strings vazias no .env não liberam o botão (placeholder não engana)', () => {
    // Regressão: com apenas `GOOGLE_CLIENT_ID=` (sem valor) no .env, o
    // login NÃO pode exibir "Continuar com Google" — o callback falharia
    // em 'config'. As páginas decidem por googleOAuthCredentials() !== null.
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    expect(googleOAuthCredentials()).toBeNull();
  });

  it('sem nenhuma variável no ambiente → null (botão oculto)', () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', undefined);
    vi.stubEnv('GOOGLE_CLIENT_SECRET', undefined);
    expect(googleOAuthCredentials()).toBeNull();
  });
});
