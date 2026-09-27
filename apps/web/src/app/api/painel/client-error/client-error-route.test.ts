/**
 * POST /api/painel/client-error (diagnóstico do sino): recebe o erro do
 * navegador (global-error) e joga no log do servidor. Sem banco — roda no
 * projeto `unit` do Vitest.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { POST } from './route';

const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

function postRequest(body: unknown): Request {
  return new Request('http://localhost/api/painel/client-error', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  consoleErrorSpy.mockClear();
});

describe('POST /api/painel/client-error', () => {
  it('sem sessão → 401 e NADA é logado', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    const response = await POST(postRequest({ message: 'boom' }));
    expect(response.status).toBe(401);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('corpo inválido → 400', async () => {
    authMock.getCurrentUser.mockResolvedValue({ id: 'u1' });
    const response = await POST(
      new Request('http://localhost/api/painel/client-error', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'não é json',
      }),
    );
    expect(response.status).toBe(400);
  });

  it('com sessão → 200 e erro no log do servidor (message + stack + url)', async () => {
    authMock.getCurrentUser.mockResolvedValue({ id: 'u1' });
    const payload = {
      message: 'RangeError: Invalid time value',
      stack: 'at formatRelativeTime (analytics-core.ts:124)',
      digest: null,
      url: 'http://localhost/painel/conversas',
    };
    const response = await POST(postRequest(payload));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    const logged = String(consoleErrorSpy.mock.calls[0]?.[1]);
    expect(logged).toContain('RangeError: Invalid time value');
    expect(logged).toContain('/painel/conversas');
  });
});
