/**
 * Consulta de CEP (ViaCEP) — unidade pura com fetch INJETADO (nunca
 * viacep.com.br real). Cobre: mapeamento feliz, CEP não encontrado
 * (erro=true e campos ausentes), CEP inválido, HTTP de erro, timeout e
 * falha de rede. A rota /api/cep/[cep] mapeia essas classes em 400/404/503.
 */

import { describe, expect, it, vi } from 'vitest';

import { CepNotFoundError, fetchCepData } from '@/lib/cep';

const okPayload = (overrides: Record<string, unknown> = {}) => ({
  cep: '01310-100',
  logradouro: 'Avenida Paulista',
  complemento: 'lado par',
  bairro: 'Bela Vista',
  localidade: 'São Paulo',
  uf: 'SP',
  ibge: '3550308',
  ddd: '11',
  ...overrides,
});

function jsonFetch(payload: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(payload), { status })) as unknown as typeof fetch;
}

function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

describe('fetchCepData', () => {
  it('mapeia o endereço completo e devolve o CEP em dígitos', async () => {
    const data = await fetchCepData('01310-100', 4_000, jsonFetch(okPayload()));
    expect(data).toEqual({
      zipCode: '01310100',
      address: 'Avenida Paulista',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
      state: 'SP',
    });
  });

  it('aceita bairro/logradouro vazios (CEPs especiais) sem inventar dados', async () => {
    const data = await fetchCepData(
      '70040-010',
      4_000,
      jsonFetch(okPayload({ logradouro: '', bairro: '' })),
    );
    expect(data.address).toBe('');
    expect(data.neighborhood).toBe('');
    expect(data.city).toBe('São Paulo');
  });

  it('CEP com erro=true → CepNotFoundError', async () => {
    await expect(fetchCepData('99999999', 4_000, jsonFetch({ erro: true }))).rejects.toBeInstanceOf(
      CepNotFoundError,
    );
  });

  it('resposta sem localidade/uf → CepNotFoundError (dado incompleto não serve)', async () => {
    await expect(
      fetchCepData('01310100', 4_000, jsonFetch(okPayload({ localidade: '' }))),
    ).rejects.toBeInstanceOf(CepNotFoundError);
    await expect(
      fetchCepData('01310100', 4_000, jsonFetch(okPayload({ uf: '' }))),
    ).rejects.toBeInstanceOf(CepNotFoundError);
  });

  it('CEP com menos de 8 dígitos → CepUnavailableError 400', async () => {
    const fetchMock = vi.fn();
    await expect(fetchCepData('01310', 4_000, fetchMock)).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('HTTP de erro da ViaCEP → CepUnavailableError com o status', async () => {
    await expect(fetchCepData('01310100', 4_000, jsonFetch({}, 500))).rejects.toMatchObject({
      status: 500,
    });
  });

  it('timeout → CepUnavailableError 408 e rede → 0', async () => {
    const aborting = (async () => {
      throw abortError();
    }) as unknown as typeof fetch;
    await expect(fetchCepData('01310100', 4_000, aborting)).rejects.toMatchObject({ status: 408 });

    const failing = (async () => {
      throw new Error('ENOTFOUND');
    }) as unknown as typeof fetch;
    await expect(fetchCepData('01310100', 4_000, failing)).rejects.toMatchObject({ status: 0 });
  });
});
