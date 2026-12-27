// ─── Cliente da WhatsApp Cloud API (Graph) — Fase 4 ──────────────
// fetch puro (sem SDK oficial da Meta no projeto): o envio de texto é um
// POST simples e o timeout/AbortController fica explícito. NUNCA logar o
// accessToken nem o corpo da mensagem (LGPD) — erros carregam só status
// + mensagem sanitizada da própria Meta.

/**
 * Versão do Graph usada nos envios. A Meta depreca versões em ~2 anos —
 * ao atualizar, testar o fluxo completo (envio + resposta de erro).
 * Sobrescrevível por env se a Meta exigir atualização emergencial.
 */
export const WHATSAPP_GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || 'v23.0';

export type SendWhatsAppTextInput = {
  accessToken: string;
  phoneNumberId: string;
  /** wa_id do destinatário (número com código do país, sem +). */
  to: string;
  body: string;
  timeoutMs?: number;
};

/** Erro do envio no Graph — status sanitizado, nunca token/corpo. O
 * `code` numérico da Meta (ex.: 131047, 130429) permite ao caller
 * classificar retry × falha por destinatário SEM parsear mensagens. */
export class WhatsAppGraphApiError extends Error {
  readonly status: number;
  readonly code: number | null;

  constructor(status: number, detail: string, code: number | null = null) {
    super(detail);
    this.name = 'WhatsAppGraphApiError';
    this.status = status;
    this.code = code;
  }
}

/** Descrição por status conhecido; demais caem no genérico. */
function describeGraphStatus(status: number, metaDetail: string | null): string {
  const base =
    status === 401
      ? 'Token do WhatsApp inválido ou expirado.'
      : status === 429
        ? 'Limite de envios do WhatsApp atingido.'
        : status >= 500
          ? 'Erro do servidor da Meta.'
          : 'Falha no envio do WhatsApp.';
  return metaDetail ? `${base} (${metaDetail})` : base;
}

/**
 * Mensagem curta + código numérico do erro da Meta (nunca o corpo inteiro).
 * A Meta ecoa o token em erros 401 ("Malformed access token EAAG…") — o
 * token real NUNCA pode chegar aos logs do worker, então ele é substituído
 * antes. O `code` é o contrato estável de erro da Cloud API (a Meta
 * orienta a tratar por code, não por status HTTP).
 */
async function readMetaErrorDetail(
  response: Response,
  accessToken: string,
): Promise<{ message: string | null; code: number | null }> {
  try {
    const payload: unknown = await response.json();
    const error = (payload as { error?: unknown }).error;
    const message = (error as { message?: unknown })?.message;
    const rawCode = (error as { code?: unknown })?.code;
    let code = typeof rawCode === 'number' ? rawCode : null;
    if (code === null && typeof message === 'string') {
      // A Meta nem sempre manda `error.code` — o payload padrão traz o
      // código no texto "(#131047) …": extrai como fallback defensivo.
      const match = /#(\d{5,6})/.exec(message);
      if (match) code = Number(match[1]);
    }
    if (typeof message !== 'string' || message.length === 0) {
      return { message: null, code };
    }
    const sanitized = message
      .replaceAll(accessToken, '[token]')
      .replace(/EA[A-Za-z0-9]{6,}/g, '[token]');
    return { message: sanitized.slice(0, 200), code };
  } catch {
    return { message: null, code: null };
  }
}

/**
 * GET genérico no Graph (descoberta/validação — Fase 7). Mesmo contrato
 * de segurança do envio: timeout explícito, detalhe de erro sanitizado
 * (token nunca em mensagem) e JSON devolvido como `unknown` para parsing
 * defensivo do caller. Lança WhatsAppGraphApiError em qualquer falha.
 */
export async function graphGet(
  path: string,
  accessToken: string,
  timeoutMs = 10_000,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`https://graph.facebook.com/${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });

    if (!response.ok) {
      const metaDetail = await readMetaErrorDetail(response, accessToken);
      const base =
        response.status === 401
          ? 'Token do WhatsApp inválido ou expirado.'
          : response.status === 404
            ? 'Recurso não encontrado para este token.'
            : 'Falha ao consultar a API da Meta.';
      throw new WhatsAppGraphApiError(
        response.status,
        metaDetail.message ? `${base} (${metaDetail.message})` : base,
        metaDetail.code,
      );
    }

    return response.json();
  } catch (error) {
    if (error instanceof WhatsAppGraphApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new WhatsAppGraphApiError(408, 'Tempo limite ao consultar a API da Meta.');
    }
    throw new WhatsAppGraphApiError(0, 'Falha de rede ao consultar a API da Meta.');
  } finally {
    clearTimeout(timer);
  }
}

/** URL pública (temporária) de um mídia da Meta (áudio/imagem/vídeo).
 * A URL expira — o painel cai para o rótulo amigável quando falhar. */
export async function getWhatsAppMediaUrl(
  mediaId: string,
  accessToken: string,
  timeoutMs = 10_000,
): Promise<string | null> {
  try {
    const payload = await graphGet(mediaId, accessToken, timeoutMs);
    if (typeof payload !== 'object' || payload === null) return null;
    const url = (payload as { url?: unknown }).url;
    return typeof url === 'string' && url.length > 0 ? url : null;
  } catch {
    return null;
  }
}

export type WhatsAppPhoneNumberInfo = {
  /** Nome verificado do número na Meta (ex.: "A Loja") — null se ausente. */
  displayName: string | null;
  /** Telefone com código do país, sem + (ex.: "5511999990000"). */
  displayPhoneNumber: string | null;
};

/**
 * Valida o token contra UM phone_number_id e devolve o nome/telefone
 * amigáveis (para o card do painel). Falha 401/404 é do token/escopo —
 * o caller mapeia para mensagem amigável antes de salvar a conexão.
 */
export async function getPhoneNumberInfo(
  accessToken: string,
  phoneNumberId: string,
): Promise<WhatsAppPhoneNumberInfo> {
  const payload = await graphGet(
    `${WHATSAPP_GRAPH_VERSION}/${phoneNumberId}?fields=display_phone_number,verified_name`,
    accessToken,
  );
  const displayName = (payload as { verified_name?: unknown }).verified_name;
  const displayPhoneNumber = (payload as { display_phone_number?: unknown }).display_phone_number;
  return {
    displayName: typeof displayName === 'string' ? displayName : null,
    displayPhoneNumber: typeof displayPhoneNumber === 'string' ? displayPhoneNumber : null,
  };
}

export type WhatsAppTokenDebugInfo = {
  /** Unix ms da expiração do token — null se não expira (ex.: system
   * user) ou se a Meta não informou (nunca inventamos data). */
  expiresAt: number | null;
};

/**
 * Inspeciona um access token via /debug_token (requer o app token
 * id|secret como Bearer) e devolve a expiração real informada pela Meta.
 * Fase 9: o token long-lived do OAuth expira em ~60 dias — a conexão
 * grava `expires_at` (0 = nunca expira) para o worker pausar a IA e o
 * painel pedir reconexão ANTES de quebrar silenciosamente. Contrato do
 * graphGet: timeout explícito, erro sanitizado (o input_token pode ser
 * ecoado pela Meta), fetch sempre mockável nos testes.
 */
export async function debugAccessToken(
  inputToken: string,
  inspectToken: string,
  timeoutMs = 10_000,
): Promise<WhatsAppTokenDebugInfo> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(
      `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/debug_token?input_token=${encodeURIComponent(inputToken)}`,
      { headers: { Authorization: `Bearer ${inspectToken}` }, signal: controller.signal },
    );

    if (!response.ok) {
      const detail = await readMetaErrorDetail(response, inspectToken);
      throw new WhatsAppGraphApiError(
        response.status,
        detail.message
          ? `Falha ao consultar o token na Meta. (${detail.message.replaceAll(inputToken, '[token]')})`
          : 'Falha ao consultar o token na Meta.',
        detail.code,
      );
    }

    const payload = (await response.json()) as { data?: unknown };
    const expiresAt = (payload.data as { expires_at?: unknown } | null | undefined)?.expires_at;
    return {
      expiresAt: typeof expiresAt === 'number' && expiresAt > 0 ? expiresAt * 1000 : null,
    };
  } catch (error) {
    if (error instanceof WhatsAppGraphApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new WhatsAppGraphApiError(408, 'Tempo limite ao consultar o token na Meta.');
    }
    throw new WhatsAppGraphApiError(0, 'Falha de rede ao consultar o token na Meta.');
  } finally {
    clearTimeout(timer);
  }
}

/** Codes de throttling da Meta (erros de rate limit do Graph, HTTP 400):
 * retryáveis — NUNCA confundir com dados quebrados. */
const GRAPH_RATE_LIMIT_CODES = new Set([
  4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80007, 80008,
]);

/**
 * Erro DEFINITIVO da conexão (WABA id inexistente, token inválido/sem
 * permissão, recurso inexistente): re-tentar não conserta — a conexão
 * está quebrada e deve ser pulada (outro número do tenant pode estar
 * saudável). 429/5xx/408/rede e 400 de throttling são INFRA — retry.
 */
export function isDefinitiveConnectionError(error: WhatsAppGraphApiError): boolean {
  if (error.status === 401 || error.status === 403 || error.status === 404) return true;
  if (error.status !== 400) return false;
  return error.code === null || !GRAPH_RATE_LIMIT_CODES.has(error.code);
}

/** Id da mensagem criada (wamid.*) na resposta de sucesso do Graph. */
function extractGraphMessageId(payload: unknown): string {
  const messages = (payload as { messages?: unknown }).messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new WhatsAppGraphApiError(502, 'Resposta do Graph sem id de mensagem.');
  }
  const id = (messages[0] as { id?: unknown }).id;
  if (typeof id !== 'string' || id.length === 0) {
    throw new WhatsAppGraphApiError(502, 'Resposta do Graph sem id de mensagem.');
  }
  return id;
}

type SendWhatsAppMessageBase = {
  accessToken: string;
  phoneNumberId: string;
  /** wa_id do destinatário (número com código do país, sem +). */
  to: string;
  timeoutMs?: number;
};

/**
 * POST compartilhado em /messages (texto, imagem e template usam a mesma
 * rota/contrato de erro). Devolve o id da mensagem na Meta (usado como
 * `Message.externalId` do OUTBOUND — idempotência contra duplo envio).
 * Lança WhatsAppGraphApiError em qualquer falha (o worker decide retry).
 */
async function postMessage(
  input: SendWhatsAppMessageBase,
  message: Record<string, unknown>,
): Promise<{ messageId: string }> {
  const timeoutMs = input.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(
      `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/${input.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: input.to,
          ...message,
        }),
        signal: controller.signal,
      },
    );

    if (!response.ok) {
      const metaDetail = await readMetaErrorDetail(response, input.accessToken);
      throw new WhatsAppGraphApiError(
        response.status,
        describeGraphStatus(response.status, metaDetail.message),
        metaDetail.code,
      );
    }

    return { messageId: extractGraphMessageId(await response.json()) };
  } catch (error) {
    if (error instanceof WhatsAppGraphApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new WhatsAppGraphApiError(408, 'Tempo limite ao enviar mensagem no Graph.');
    }
    throw new WhatsAppGraphApiError(0, 'Falha de rede ao enviar mensagem no Graph.');
  } finally {
    clearTimeout(timer);
  }
}

/** Envia uma mensagem de texto. */
export async function sendWhatsAppTextMessage(
  input: SendWhatsAppTextInput,
): Promise<{ messageId: string }> {
  return postMessage(input, { type: 'text', text: { body: input.body } });
}

export type SendWhatsAppImageInput = SendWhatsAppMessageBase & {
  /** URL pública da imagem (a Meta baixa; precisa ser https e durável). */
  imageUrl: string;
  /** Legenda da imagem — Meta limita a 1024 caracteres. */
  caption?: string;
};

/**
 * Envia uma imagem com legenda opcional (a oferta do dia das campanhas).
 * A Meta baixa a imagem da URL — sem upload prévio de mídia necessário
 * para envios em tempo real.
 */
export async function sendWhatsAppImageMessage(
  input: SendWhatsAppImageInput,
): Promise<{ messageId: string }> {
  return postMessage(input, {
    type: 'image',
    image: input.caption
      ? { link: input.imageUrl, caption: input.caption }
      : { link: input.imageUrl },
  });
}

export type SendWhatsAppTemplateInput = SendWhatsAppMessageBase & {
  /** Nome do template aprovado na Meta (ex.: "oferta_do_dia"). */
  templateName: string;
  /** Código de idioma aprovado, ex.: "pt_BR" — precisa casar com a Meta. */
  languageCode: string;
  /** Texto do parâmetro único {{1}} do body (o restante é fixo na Meta). */
  bodyText: string;
};

export type MetaMessageTemplate = {
  /** Nome exato do template na Meta. */
  name: string;
  /** Estado na Meta: APPROVED, PENDING, REJECTED, PAUSED, DISABLED… */
  status: string;
  /** Categoria: MARKETING, UTILITY ou AUTHENTICATION. */
  category: string;
  /** Código de idioma deste registro (um template pode ter vários). */
  language: string;
  /** Componentes crus do template (parsing defensivo no caller). */
  components: unknown;
};

/**
 * Templates da conta WABA (GET /{waba_id}/message_templates) — usado na
 * pré-validação de campanhas: só template aprovado, de Marketing e com o
 * formato que o envio preenche (1 parâmetro {{1}} no body) pode ser
 * usado. Campos lidos defensivamente: payload da Meta é desconhecido.
 */
export async function getMessageTemplates(
  businessAccountId: string,
  accessToken: string,
): Promise<MetaMessageTemplate[]> {
  const payload = await graphGet(
    `${WHATSAPP_GRAPH_VERSION}/${businessAccountId}/message_templates?fields=name,status,category,language,components`,
    accessToken,
  );
  if (!Array.isArray((payload as { data?: unknown }).data)) return [];
  const rows = (payload as { data: Array<Record<string, unknown>> }).data;
  const templates: MetaMessageTemplate[] = [];
  for (const row of rows) {
    if (
      typeof row['name'] === 'string' &&
      typeof row['status'] === 'string' &&
      typeof row['category'] === 'string' &&
      typeof row['language'] === 'string'
    ) {
      templates.push({
        name: row['name'],
        status: row['status'],
        category: row['category'],
        language: row['language'],
        components: row['components'],
      });
    }
  }
  return templates;
}

/**
 * Phone number ids de uma conta WABA (GET /{waba_id}/phone_numbers) —
 * validação no momento de CONECTAR: o businessAccountId colado precisa
 * ser um WABA real DO token e conter o phoneNumberId (dados trocados
 * matam campanhas na hora H — causa real de FALHA_INTERNA em produção).
 */
export async function getWabaPhoneNumbers(
  businessAccountId: string,
  accessToken: string,
): Promise<string[]> {
  const payload = await graphGet(
    `${WHATSAPP_GRAPH_VERSION}/${businessAccountId}/phone_numbers?fields=id`,
    accessToken,
  );
  if (!Array.isArray((payload as { data?: unknown }).data)) return [];
  const ids: string[] = [];
  for (const row of (payload as { data: Array<Record<string, unknown>> }).data) {
    const id = row['id'];
    if (typeof id === 'string' && /^\d{8,64}$/.test(id)) ids.push(id);
  }
  return ids;
}

/**
 * Envia mensagem de TEMPLATE aprovado (categoria Marketing) — único canal
 * fora da janela de 24h. O template deve ter um único parâmetro de body
 * ({{1}}) que recebe o texto completo da oferta; a Meta rejeita qualquer
 * template que não esteja aprovado com esse formato exato.
 */
export async function sendWhatsAppTemplateMessage(
  input: SendWhatsAppTemplateInput,
): Promise<{ messageId: string }> {
  return postMessage(input, {
    type: 'template',
    template: {
      name: input.templateName,
      language: { code: input.languageCode },
      components: [{ type: 'body', parameters: [{ type: 'text', text: input.bodyText }] }],
    },
  });
}
