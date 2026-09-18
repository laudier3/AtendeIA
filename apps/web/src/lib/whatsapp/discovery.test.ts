/**
 * Unit da descoberta de números (Fase 7): fetch SEMPRE mockado — nenhum
 * teste encosta em graph.facebook.com. Contrato: a cadeia debug_token →
 * WABAs → phone_numbers devolve os números com nome/telefone; o fallback
 * /me/businesses cobre tokens sem debug_token; estrutura estranha ou
 * falha degrada para a próxima estratégia (esgotadas → null, e a UI
 * oferece o modo manual); o app token (id|secret) é preferido no
 * debug_token; formatBrPhone formata números BR.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { discoverWhatsAppNumbers, formatBrPhone } from './discovery';

const TOKEN = 'EAAG-token-secreto-teste';
const WABA = '102289599326934';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('formatBrPhone', () => {
  it('formata o display_phone_number BR da Meta', () => {
    expect(formatBrPhone('5511999990000')).toBe('+55 11 99999-0000');
    expect(formatBrPhone('5521988776655')).toBe('+55 21 98877-6655');
  });

  it('null → null; id fora do padrão BR → +número (defensivo)', () => {
    expect(formatBrPhone(null)).toBeNull();
    expect(formatBrPhone('123456789012345')).toBe('+123456789012345');
  });
});

describe('discoverWhatsAppNumbers', () => {
  it('cadeia debug_token → WABAs → phone_numbers devolve os números', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/debug_token')) {
        expect(url).toContain(`input_token=${encodeURIComponent(TOKEN)}`);
        return jsonResponse({
          data: {
            app_id: '111222333',
            is_valid: true,
            granular_scopes: [
              { scope: 'whatsapp_business_management', target_ids: [WABA] },
              { scope: 'whatsapp_business_messaging', target_ids: [WABA] },
            ],
          },
        });
      }
      if (url.includes(`/${WABA}/phone_numbers`)) {
        return jsonResponse({
          data: [
            { id: '5511999990000', display_phone_number: '5511999990000', verified_name: 'A Loja' },
            { id: '5521988776655', display_phone_number: '5521988776655', verified_name: 'Vendas' },
          ],
        });
      }
      throw new Error(`URL inesperada: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const numbers = await discoverWhatsAppNumbers(TOKEN);
    expect(numbers).toHaveLength(2);
    expect(numbers?.[0]).toEqual({
      phoneNumberId: '5511999990000',
      businessAccountId: WABA,
      displayName: 'A Loja',
      displayPhoneNumber: '5511999990000',
    });
  });

  it('usa o app token (id|secret) como Bearer no debug_token quando informado', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/debug_token')) {
        expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe(
          'Bearer 111222333|appsecret',
        );
        return jsonResponse({ data: { granular_scopes: [] } });
      }
      return jsonResponse({ data: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(discoverWhatsAppNumbers(TOKEN, '111222333|appsecret')).resolves.toBeNull();
  });

  it('debug_token sem target_ids → fallback /me/businesses', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/debug_token')) {
        return jsonResponse({ data: { is_valid: true, granular_scopes: [] } });
      }
      if (url.includes('/me/businesses')) {
        return jsonResponse({ data: [{ id: '999888777666555' }] });
      }
      if (url.includes('/999888777666555/owned_whatsapp_business_accounts')) {
        return jsonResponse({ data: [{ id: WABA }] });
      }
      if (url.includes(`/${WABA}/phone_numbers`)) {
        return jsonResponse({ data: [{ id: '5511999990000' }] });
      }
      throw new Error(`URL inesperada: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const numbers = await discoverWhatsAppNumbers(TOKEN);
    expect(numbers).toEqual([
      {
        phoneNumberId: '5511999990000',
        businessAccountId: WABA,
        displayName: null,
        displayPhoneNumber: null,
      },
    ]);
  });

  it('tudo falhando → null (a UI oferece o modo manual)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ data: [] })),
    );
    await expect(discoverWhatsAppNumbers(TOKEN)).resolves.toBeNull();
  });

  it('erro da Meta ecoando o token → engolido e devolve null, sem vazar token', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: { message: `Malformed access token ${TOKEN}` } }, 401),
      ),
    );

    await expect(discoverWhatsAppNumbers(TOKEN)).resolves.toBeNull();
    consoleSpy.mockRestore();
  });
});
