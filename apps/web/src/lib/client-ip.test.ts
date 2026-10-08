import { beforeEach, describe, expect, it, vi } from 'vitest';

// getClientIp importa next/headers dinamicamente; mockamos o retorno de
// headers() para simular as cadeias XFF reais do nginx (append) sem rede.
const headersMock = vi.hoisted(() => vi.fn());

vi.mock('next/headers', () => ({
  headers: headersMock,
}));

import { getClientIp } from './client-ip';

/**
 * Regressão de segurança: o código antigo usava o PRIMEIRO entry do
 * x-forwarded-for — valor forjável pelo cliente (bypass de rate limit
 * de login/registro atacando a origem direto). O correto é o ÚLTIMO
 * entry, que o nginx appenda ($proxy_add_x_forwarded_for) e representa
 * o peer direto — nunca controlado por quem envia o request.
 */
describe('getClientIp (anti-spoof de XFF)', () => {
  beforeEach(() => headersMock.mockReset());

  it('usa o ÚLTIMO entry do x-forwarded-for (o que o nginx appenda)', async () => {
    headersMock.mockResolvedValue(new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }));
    await expect(getClientIp()).resolves.toBe('5.6.7.8');
  });

  it('ignora entries forjados pelo cliente em cadeias longas', async () => {
    headersMock.mockResolvedValue(
      new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1, 141.101.76.21' }),
    );
    await expect(getClientIp()).resolves.toBe('141.101.76.21');
  });

  it('cadeia com espaços e entradas vazias resolve o último entry válido', async () => {
    headersMock.mockResolvedValue(new Headers({ 'x-forwarded-for': '9.9.9.9, , 8.8.8.8 ' }));
    await expect(getClientIp()).resolves.toBe('8.8.8.8');
  });

  it('cai para x-real-ip quando não há x-forwarded-for', async () => {
    headersMock.mockResolvedValue(new Headers({ 'x-real-ip': '9.9.9.9' }));
    await expect(getClientIp()).resolves.toBe('9.9.9.9');
  });

  it('retorna unknown sem nenhum header', async () => {
    headersMock.mockResolvedValue(new Headers());
    await expect(getClientIp()).resolves.toBe('unknown');
  });
});
