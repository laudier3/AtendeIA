// ─── Consulta de CEP (ViaCEP) ─────────────────────────────────────
// Pura (fetch injetável para teste): o browser nunca chama a ViaCEP
// direto — a rota /api/cep/[cep] é o proxy. Timeout próprio (a ViaCEP
// pode demorar), erros mapeados para classes honestas e campos em
// branco (`bairro`/`logradouro` podem vir vazios para CEPs especiais).

import { isValidCep, onlyDigits } from '@smartatende/validation';

export type CepData = {
  zipCode: string;
  address: string;
  neighborhood: string;
  city: string;
  state: string;
};

export class CepNotFoundError extends Error {
  constructor() {
    super('CEP não encontrado.');
    this.name = 'CepNotFoundError';
  }
}

export class CepUnavailableError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'CepUnavailableError';
    this.status = status;
  }
}

/**
 * Consulta o CEP na ViaCEP (formato 00000000). Lança CepNotFoundError
 * (erro=true na resposta), CepUnavailableError (rede/timeout/HTTP) —
 * nunca devolve dados parciais inventados.
 */
export async function fetchCepData(
  cep: string,
  timeoutMs = 4_000,
  fetchImpl: typeof fetch = fetch,
): Promise<CepData> {
  const digits = onlyDigits(cep);
  if (!isValidCep(digits)) {
    throw new CepUnavailableError('CEP inválido.', 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`https://viacep.com.br/ws/${digits}/json/`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new CepUnavailableError(`ViaCEP respondeu ${response.status}.`, response.status);
    }
    const payload = (await response.json()) as Record<string, unknown>;
    if (payload['erro'] === true) throw new CepNotFoundError();

    const localidade = typeof payload['localidade'] === 'string' ? payload['localidade'] : '';
    const uf = typeof payload['uf'] === 'string' ? payload['uf'].toUpperCase() : '';
    if (!localidade || !uf) throw new CepNotFoundError();

    return {
      zipCode: digits,
      address: typeof payload['logradouro'] === 'string' ? payload['logradouro'].trim() : '',
      neighborhood: typeof payload['bairro'] === 'string' ? payload['bairro'].trim() : '',
      city: localidade.trim(),
      state: uf,
    };
  } catch (error) {
    if (error instanceof CepNotFoundError || error instanceof CepUnavailableError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new CepUnavailableError('Tempo esgotado ao consultar o CEP.', 408);
    }
    throw new CepUnavailableError('Falha de rede ao consultar o CEP.', 0);
  } finally {
    clearTimeout(timer);
  }
}
