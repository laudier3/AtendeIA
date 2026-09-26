// ─── Configuração automática do webhook no app da Meta (Fase 7) ──
// Puro (sem server-only/Next): com WHATSAPP_APP_ID + WHATSAPP_APP_SECRET
// no servidor, o fluxo "conectar só com o token" termina SEM nenhum passo
// no painel da Meta — o app é inscrito no WABA e a URL de webhook é
// gravada aqui. A Meta chama imediatamente o GET do nosso webhook
// (hub.challenge) e a conexão vira ACTIVE sozinha.
//
// ⚠️ POST /{app_id}/subscriptions SUBSTITUI a configuração de webhook do
// app — a UI avisa no checkbox. Falha aqui é NÃO-FATAL: o caller deixa a
// conexão como PENDING_VERIFICATION e mostra o passo manual.

import { WHATSAPP_GRAPH_VERSION, WhatsAppGraphApiError } from '@/lib/whatsapp/graph';

export type MetaAppCredentials = {
  appId: string;
  appSecret: string;
};

/** Credenciais do app da Meta no servidor — sem elas, o modo automático
 * fica indisponível (a descoberta por token continua funcionando). */
export function metaAppCredentials(): MetaAppCredentials | null {
  const appId = process.env.WHATSAPP_APP_ID;
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appId || !appSecret) return null;
  return { appId, appSecret };
}

/** App access token (id|secret) — o formato que a Meta aceita na API. */
export function appAccessToken(credentials: MetaAppCredentials): string {
  return `${credentials.appId}|${credentials.appSecret}`;
}

/** Detalhe curto e SEM secrets do erro da Meta (ela ecoa o token usado). */
async function readMetaErrorDetail(response: Response, token: string): Promise<string | null> {
  try {
    const payload: unknown = await response.json();
    const message = (payload as { error?: { message?: unknown } }).error?.message;
    if (typeof message !== 'string' || message.length === 0) return null;
    return message
      .replaceAll(token, '[token]')
      .replace(/EA[A-Za-z0-9]{6,}/g, '[token]')
      .slice(0, 200);
  } catch {
    return null;
  }
}

/** POST JSON no Graph com app token — mesma sanitarização do cliente de envio. */
async function metaPost(
  path: string,
  token: string,
  body: Record<string, string>,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(`https://graph.facebook.com/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await readMetaErrorDetail(response, token);
      throw new WhatsAppGraphApiError(
        response.status,
        detail
          ? `Falha ao configurar o webhook na Meta. (${detail})`
          : 'Falha ao configurar o webhook na Meta.',
      );
    }
    return response.json();
  } catch (error) {
    if (error instanceof WhatsAppGraphApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new WhatsAppGraphApiError(408, 'Tempo limite ao configurar o webhook na Meta.');
    }
    throw new WhatsAppGraphApiError(0, 'Falha de rede ao configurar o webhook na Meta.');
  } finally {
    clearTimeout(timer);
  }
}

export type ConfigureWebhookInput = {
  wabaId: string;
  /** URL pública do nosso webhook: {baseUrl}/api/webhooks/whatsapp/{connectionId} */
  callbackUrl: string;
  /** Token de verificação da conexão (a Meta vai usá-lo no hub.challenge). */
  verifyToken: string;
};

/**
 * Inscreve o app no WABA e grava a URL de webhook + token de verificação.
 * Requer as credenciais do app (metaAppCredentials) — sem elas lança.
 * A Meta verifica a URL imediatamente: nosso GET responde o challenge e
 * markWebhookVerified ativa a conexão. Qualquer falha LANÇA (não-fatal
 * para o caller).
 */
export async function configureWebhookAutomatically(input: ConfigureWebhookInput): Promise<void> {
  const credentials = metaAppCredentials();
  if (!credentials) {
    throw new WhatsAppGraphApiError(
      0,
      'WHATSAPP_APP_ID/WHATSAPP_APP_SECRET ausentes — webhook automático indisponível.',
    );
  }
  const token = appAccessToken(credentials);
  const versioned = WHATSAPP_GRAPH_VERSION;

  // 1. Webhook do app (substitui a config atual do app na Meta).
  // fields inclui os statuses de entrega/leitura (consumidos pelo webhook
  // para os ticks do painel); message_reads é legado da Meta, inofensivo.
  await metaPost(`${versioned}/${credentials.appId}/subscriptions`, token, {
    object: 'whatsapp_business_account',
    callback_url: input.callbackUrl,
    verify_token: input.verifyToken,
    fields: 'messages,message_deliveries,message_reads',
    include_values: 'true',
  });

  // 2. Inscreve o app na conta WABA (sem isso os eventos não fluem).
  await metaPost(`${versioned}/${input.wabaId}/subscribed_apps`, token, {});
}
