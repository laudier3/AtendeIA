// ─── Cliente da Evolution API (v2) — WhatsApp via QR Code ─────────────
// fetch puro, mesmo contrato de segurança do graph.ts da Meta: timeout
// explícito com AbortController, erros sanitizados (NUNCA apikey, token
// de instância, corpo de mensagem ou QR nos logs) e resposta devolvida
// como `unknown` para parsing defensivo do caller. As chamadas ficam
// todas server-side: o CSP do app bloqueia connect-src externo no client.

/**
 * Erro de qualquer chamada à Evolution API. `status` = status HTTP
 * (0 = falha de rede/timeout); `detail` é a mensagem sanitizada do
 * provedor (ou genérica quando o provedor não informa) — nunca contém
 * secrets nem o corpo completo do erro.
 */
export class EvolutionApiError extends Error {
  readonly status: number;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = 'EvolutionApiError';
    this.status = status;
  }
}

type EvolutionRequestOptions = {
  /** apikey de autenticação: a global da Evolution (gestão de instâncias). */
  apikey: string;
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Lê o detalhe do erro da Evolution sem vazar secrets. A Evolution ecoa
 * a apikey/token em alguns erros — o valor é substituído antes de seguir.
 * O body de erro pode vir em vários formatos (v2 usa `response.message`
 * como array de strings); a extração é defensiva e o resultado truncado.
 */
async function readEvolutionErrorDetail(
  response: Response,
  apikey: string,
): Promise<string | null> {
  try {
    const payload: unknown = await response.json();
    const responseField = (payload as { response?: unknown }).response;
    const messageField = (responseField as { message?: unknown } | null | undefined)?.message;
    let message: string | null = null;
    if (typeof messageField === 'string') {
      message = messageField;
    } else if (Array.isArray(messageField) && typeof messageField[0] === 'string') {
      message = messageField[0] ?? null;
    } else if (typeof (payload as { error?: unknown }).error === 'string') {
      message = (payload as { error: string }).error;
    }
    if (message === null || message.length === 0) return null;
    return message.replaceAll(apikey, '[apikey]').slice(0, 200);
  } catch {
    return null;
  }
}

function describeEvolutionStatus(status: number, detail: string | null): string {
  const base =
    status === 401
      ? 'Chave da Evolution API inválida.'
      : status === 404
        ? 'Instância não encontrada na Evolution API.'
        : status >= 500
          ? 'Erro do servidor da Evolution API.'
          : 'Falha na comunicação com a Evolution API.';
  return detail ? `${base} (${detail})` : base;
}

/**
 * Requisição genérica à Evolution API. Lança EvolutionApiError em qualquer
 * falha (status não-2xx, timeout ou rede) — o caller nunca vê o corpo cru.
 */
export async function evolutionRequest(
  baseUrl: string,
  path: string,
  options: EvolutionRequestOptions,
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const url = `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;

  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: {
        apikey: options.apikey,
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await readEvolutionErrorDetail(response, options.apikey);
      throw new EvolutionApiError(
        response.status,
        describeEvolutionStatus(response.status, detail),
      );
    }

    // 204 (ex.: logout) não tem corpo.
    if (response.status === 204) return null;
    return response.json();
  } catch (error) {
    if (error instanceof EvolutionApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new EvolutionApiError(408, 'Tempo limite ao consultar a Evolution API.');
    }
    throw new EvolutionApiError(0, 'Falha de rede ao consultar a Evolution API.');
  } finally {
    clearTimeout(timer);
  }
}

export type EvolutionCreateInput = {
  /** Nome ÚNICO da instância na Evolution (global no servidor da Evolution). */
  instanceName: string;
  /**
   * Token da instância gerado por NÓS (crypto.randomBytes) — a Evolution o
   * usa como apikey daquela instância e o ecoa no campo `apikey` dos
   * webhooks, permitindo validar a origem sem confiar só no header.
   */
  instanceToken: string;
  /**
   * Segredo próprio por instância (gerado por nós) enviado pela Evolution
   * no header customizado de CADA entrega de webhook — autenticação HMAC-free
   * por comparação de hash (mesmo espírito do verify token da Meta).
   */
  webhookSecret: string;
  /** URL pública do webhook desta aplicação (APP_URL + rota do webhook). */
  webhookUrl: string;
};

/**
 * Cria uma instância WHATSAPP-BAILEYS (WhatsApp Web — compatível com QR
 * Code) já pedindo o QR e configurando o webhook por eventos. A resposta
 * é `unknown` — o service layer faz o parsing defensivo e mapeia para o
 * estado interno da conexão.
 */
export async function evolutionCreateInstance(
  baseUrl: string,
  apikey: string,
  input: EvolutionCreateInput,
): Promise<unknown> {
  return evolutionRequest(baseUrl, '/instance/create', {
    apikey,
    method: 'POST',
    body: {
      instanceName: input.instanceName,
      qrcode: true,
      integration: 'WHATSAPP-BAILEYS',
      token: input.instanceToken,
      webhook: {
        enabled: true,
        url: input.webhookUrl,
        // byEvents FALSE de propósito: com true a Evolution APPENDA o
        // sufixo do evento na URL (…/connection-update) — a rota única
        // do webhook recebe TODOS os eventos no caminho exato e decide
        // pelo campo `event` do corpo (validado na Evolution 2.2.3 real).
        byEvents: false,
        base64: false,
        headers: { 'X-Smartatende-Webhook-Secret': input.webhookSecret },
        events: ['QRCODE_UPDATED', 'CONNECTION_UPDATE', 'MESSAGES_UPSERT'],
      },
    },
  });
}

/**
 * Garante o webhook da instância (idempotente). Usado como reforço quando
 * a criação não aceitou a config embutida (versões da Evolution divergem
 * entre config no create e POST /webhook/set) — o caller decide chamar.
 */
export async function evolutionSetInstanceWebhook(
  baseUrl: string,
  apikey: string,
  input: {
    instanceName: string;
    webhookSecret: string;
    webhookUrl: string;
  },
): Promise<unknown> {
  return evolutionRequest(baseUrl, `/webhook/set/${encodeURIComponent(input.instanceName)}`, {
    apikey,
    method: 'POST',
    body: {
      webhook: {
        enabled: true,
        url: input.webhookUrl,
        // Igual ao create: URL exata (a Evolution não appenda o evento).
        byEvents: false,
        base64: false,
        headers: { 'X-Smartatende-Webhook-Secret': input.webhookSecret },
        events: ['QRCODE_UPDATED', 'CONNECTION_UPDATE', 'MESSAGES_UPSERT'],
      },
    },
  });
}

/** QR atual (e pairing code) da instância — expira em ~1 min na Evolution. */
export async function evolutionFetchQrCode(
  baseUrl: string,
  apikey: string,
  instanceName: string,
): Promise<unknown> {
  return evolutionRequest(baseUrl, `/instance/connect/${encodeURIComponent(instanceName)}`, {
    apikey,
  });
}

/** Estado da conexão (open | connecting | close) direto da Evolution. */
export async function evolutionConnectionState(
  baseUrl: string,
  apikey: string,
  instanceName: string,
): Promise<unknown> {
  return evolutionRequest(
    baseUrl,
    `/instance/connectionState/${encodeURIComponent(instanceName)}`,
    { apikey },
  );
}

/** Desconecta o número (logout do WhatsApp Web) — mantém a instância viva. */
export async function evolutionLogoutInstance(
  baseUrl: string,
  apikey: string,
  instanceName: string,
): Promise<unknown> {
  return evolutionRequest(baseUrl, `/instance/logout/${encodeURIComponent(instanceName)}`, {
    apikey,
    method: 'DELETE',
    timeoutMs: 20_000,
  });
}

/** Apaga a instância na Evolution (destrutivo — usado no delete do painel). */
export async function evolutionDeleteInstance(
  baseUrl: string,
  apikey: string,
  instanceName: string,
): Promise<unknown> {
  return evolutionRequest(baseUrl, `/instance/delete/${encodeURIComponent(instanceName)}`, {
    apikey,
    method: 'DELETE',
    timeoutMs: 20_000,
  });
}

/**
 * Envia mensagem de texto. `number` = dígitos E.164 do destinatário
 * (sem +, sem @s.whatsapp.net). Devolve o id da mensagem na Evolution
 * (usado como Message.externalId do OUTBOUND — idempotência de envio).
 */
export async function evolutionSendText(
  baseUrl: string,
  apikey: string,
  input: { instanceName: string; number: string; text: string },
): Promise<unknown> {
  return evolutionRequest(baseUrl, `/message/sendText/${encodeURIComponent(input.instanceName)}`, {
    apikey,
    method: 'POST',
    body: { number: input.number, text: input.text },
  });
}
