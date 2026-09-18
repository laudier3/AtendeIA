import { afterEach, describe, expect, it, vi } from 'vitest';

import { ResendApiError, sendViaResend } from '@/lib/email/mailer';

const PARAMS = {
  apiKey: 're_teste',
  from: 'smartatende <no-reply@exemplo.com>',
  to: 'cliente@exemplo.com',
  subject: 'Assunto',
  html: '<p>corpo</p>',
};

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sendViaResend', () => {
  it('envia POST com Authorization Bearer e payload completo', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { id: 're_123' }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendViaResend(PARAMS);

    expect(result).toEqual({ id: 're_123' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    const { method, headers, body } = init as {
      method: string;
      headers: Record<string, string>;
      body: string;
    };
    expect(method).toBe('POST');
    expect(headers.Authorization).toBe('Bearer re_teste');
    const payload = JSON.parse(body) as Record<string, unknown>;
    expect(payload.from).toBe(PARAMS.from);
    expect(payload.to).toEqual([PARAMS.to]);
    expect(payload.subject).toBe(PARAMS.subject);
    expect(payload.html).toBe(PARAMS.html);
  });

  it('mapeia 401 para ResendApiError sanitizado', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(401, {})));
    await expect(sendViaResend(PARAMS)).rejects.toBeInstanceOf(ResendApiError);
    await expect(sendViaResend(PARAMS)).rejects.toMatchObject({
      status: 401,
      message: expect.stringContaining('401'),
    });
  });

  it('mapeia 422 com orientação de domínio/remetente verificados', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(422, {})));
    await expect(sendViaResend(PARAMS)).rejects.toMatchObject({
      name: 'ResendApiError',
      status: 422,
      message: expect.stringContaining('verificados'),
    });
  });

  it('mapeia 429 e 5xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(429, {})));
    await expect(sendViaResend(PARAMS)).rejects.toMatchObject({ status: 429 });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(500, {})));
    await expect(sendViaResend(PARAMS)).rejects.toMatchObject({ status: 500 });
  });

  it('resposta 200 sem id vira ResendApiError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, {})));
    await expect(sendViaResend(PARAMS)).rejects.toMatchObject({
      name: 'ResendApiError',
      status: 200,
    });
  });

  it('abort por timeout vira ResendApiError com status 0', async () => {
    const abortError = Object.assign(new Error('The operation was aborted'), {
      name: 'AbortError',
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortError));
    await expect(sendViaResend(PARAMS)).rejects.toMatchObject({
      name: 'ResendApiError',
      status: 0,
      message: expect.stringContaining('tempo'),
    });
  });

  it('erro de rede é repassado sem virar ResendApiError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(sendViaResend(PARAMS)).rejects.toThrow('fetch failed');
  });
});
