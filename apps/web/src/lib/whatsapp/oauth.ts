// ─── "Entrar com Facebook" — OAuth padrão do Facebook Login ────────
// Puro (sem server-only/Next): o cliente autoriza o app da Meta no dialog
// do Facebook e o servidor troca o code por um token dele — o code e o
// client_secret NUNCA aparecem em logs (erros sanitizados, mesmo contrato
// do graph.ts). NÃO é o embedded signup com config_id (exige Tech Provider
// certificado): aqui o cliente precisa já ter um WABA na conta da Meta.
//
// Peças:
//   - buildMetaOAuthUrl      → URL do dialog (start)
//   - createOAuthState / verifyOAuthState → CSRF (AES-GCM, 10 min)
//   - exchangeCodeForAccessToken / exchangeForLongLivedToken → Graph
//   - encryptOAuthPayload / decryptOAuthPayload → cookie do picker
//   - capOAuthNumbers / resolveOAuthNumber → payload sob 4KB + fonte de
//     verdade no picker (nunca confiar em valores enviados pelo cliente).

import { decryptSecret, encryptSecret } from '@/lib/whatsapp/crypto';
import { WhatsAppGraphApiError, WHATSAPP_GRAPH_VERSION } from '@/lib/whatsapp/graph';
import type { DiscoveredWhatsAppNumber } from '@/lib/whatsapp/discovery';
import {
  createOAuthState as createGenericOAuthState,
  verifyOAuthState as verifyGenericOAuthState,
  OAUTH_STATE_TTL_MS,
} from '@/lib/oauth-state';

/** Scopes pedidos no dialog — cobrem gestão de WABA + envio de mensagens. */
const OAUTH_SCOPES = 'whatsapp_business_management,whatsapp_business_messaging,business_management';

/** Máximo de números no cookie do picker (limite ~4KB dos navegadores). */
export const OAUTH_MAX_NUMBERS = 10;

/**
 * URL do dialog de autorização. O redirect_uri precisa ser EXATAMENTE o
 * registrado em "Valid OAuth Redirect URIs" no app da Meta (senão erro 191).
 */
export function buildMetaOAuthUrl(input: {
  appId: string;
  redirectUri: string;
  state: string;
}): string {
  const params = new URLSearchParams({
    client_id: input.appId,
    redirect_uri: input.redirectUri,
    state: input.state,
    scope: OAUTH_SCOPES,
    response_type: 'code',
  });
  return `https://www.facebook.com/${WHATSAPP_GRAPH_VERSION}/dialog/oauth?${params.toString()}`;
}

/**
 * State CSRF: AES-GCM com AUTH_SECRET (não forjável) + expiração de 10 min
 * (implementação genérica em lib/oauth-state.ts — compartilhada com o
 * login Google). `now` injetável para teste. Não é one-time: replay
 * dentro da validade é aceito (o code é single-use na Meta e o resultado
 * fica amarrado à sessão).
 */
export function createOAuthState(authSecret: string, now = Date.now()): string {
  return createGenericOAuthState(authSecret, {}, OAUTH_STATE_TTL_MS, now);
}

/** Falha-fechada: qualquer problema (tamper, expirado, malformado) → false. */
export function verifyOAuthState(encoded: string, authSecret: string, now = Date.now()): boolean {
  return verifyGenericOAuthState(encoded, authSecret, now) !== null;
}

/** Sanitiza a mensagem de erro do oauth endpoint — nunca vaza secrets. */
function sanitizeOAuthError(message: string, code: string, appSecret: string): string {
  let sanitized = message.replaceAll(appSecret, '[secret]');
  if (code.length > 0) sanitized = sanitized.replaceAll(code, '[code]');
  return sanitized.replace(/EA[A-Za-z0-9]{6,}/g, '[token]').slice(0, 200);
}

/** Lê o detalhe do erro do endpoint oauth (shape {error:{message,...}}). */
async function readOAuthErrorDetail(
  response: Response,
  code: string,
  appSecret: string,
): Promise<string | null> {
  try {
    const payload: unknown = await response.json();
    const message = (payload as { error?: { message?: unknown } })?.error?.message;
    if (typeof message !== 'string' || message.length === 0) return null;
    return sanitizeOAuthError(message, code, appSecret);
  } catch {
    return null;
  }
}

/**
 * Troca o code do dialog por um access token do usuário. POST
 * form-urlencoded (client_secret NUNCA em URL/query). Lança
 * WhatsAppGraphApiError com o mesmo contrato do graph.ts (0 rede / 408
 * timeout / status real + detalhe sanitizado).
 */
export async function exchangeCodeForAccessToken(input: {
  code: string;
  redirectUri: string;
  appId: string;
  appSecret: string;
  timeoutMs?: number;
}): Promise<{ accessToken: string }> {
  const timeoutMs = input.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const body = new URLSearchParams({
      client_id: input.appId,
      client_secret: input.appSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
    });
    const response = await fetch(
      `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/oauth/access_token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: controller.signal,
      },
    );

    if (!response.ok) {
      const detail = await readOAuthErrorDetail(response, input.code, input.appSecret);
      const base =
        response.status === 400
          ? 'Autorização do Facebook inválida ou expirada.'
          : 'Falha ao trocar a autorização com o Facebook.';
      throw new WhatsAppGraphApiError(response.status, detail ? `${base} (${detail})` : base);
    }

    const payload = (await response.json()) as { access_token?: unknown };
    if (typeof payload.access_token !== 'string' || payload.access_token.length === 0) {
      throw new WhatsAppGraphApiError(502, 'Resposta do Facebook sem token de acesso.');
    }
    return { accessToken: payload.access_token };
  } catch (error) {
    if (error instanceof WhatsAppGraphApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new WhatsAppGraphApiError(408, 'Tempo limite ao falar com o Facebook.');
    }
    throw new WhatsAppGraphApiError(0, 'Falha de rede ao falar com o Facebook.');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Troca o token de usuário (curto, ~1-2h) por um long-lived (~60 dias).
 * O caller trata falha como FATAL: persistir o curto quebraria a conexão
 * em horas, invisível até o webhook parar.
 */
export async function exchangeForLongLivedToken(input: {
  accessToken: string;
  appId: string;
  appSecret: string;
  timeoutMs?: number;
}): Promise<{ accessToken: string }> {
  const timeoutMs = input.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const params = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: input.appId,
      client_secret: input.appSecret,
      fb_exchange_token: input.accessToken,
    });
    const response = await fetch(
      `https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/oauth/access_token?${params.toString()}`,
      { signal: controller.signal },
    );

    if (!response.ok) {
      // Aqui não há code — o token ecoado cai no regex EA… → [token].
      const detail = await readOAuthErrorDetail(response, '', input.appSecret);
      throw new WhatsAppGraphApiError(
        response.status,
        detail
          ? `Falha ao estender o token do Facebook. (${detail})`
          : 'Falha ao estender o token do Facebook.',
      );
    }

    const payload = (await response.json()) as { access_token?: unknown };
    if (typeof payload.access_token !== 'string' || payload.access_token.length === 0) {
      throw new WhatsAppGraphApiError(502, 'Resposta do Facebook sem token estendido.');
    }
    return { accessToken: payload.access_token };
  } catch (error) {
    if (error instanceof WhatsAppGraphApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new WhatsAppGraphApiError(408, 'Tempo limite ao falar com o Facebook.');
    }
    throw new WhatsAppGraphApiError(0, 'Falha de rede ao falar com o Facebook.');
  } finally {
    clearTimeout(timer);
  }
}

/** Payload do cookie do picker (token + números descobertos + expiração). */
export type OAuthPayload = {
  accessToken: string;
  exp: number;
  numbers: DiscoveredWhatsAppNumber[];
};

/** Validade do cookie do picker (o cliente escolhe o número neste tempo). */
export const OAUTH_COOKIE_TTL_MS = 10 * 60_000;

/**
 * Garante o payload sob o limite de ~4KB dos cookies: a descoberta pode
 * devolver até 10 WABAs × 50 números (100KB!) — corta para 10 e trima o
 * displayName (60 chars). Chamar SEMPRE antes de criptografar.
 */
export function capOAuthNumbers(numbers: DiscoveredWhatsAppNumber[]): DiscoveredWhatsAppNumber[] {
  return numbers.slice(0, OAUTH_MAX_NUMBERS).map((number) => ({
    ...number,
    displayName: number.displayName === null ? null : number.displayName.slice(0, 60),
  }));
}

/** Encripta o payload do cookie (AES-GCM com AUTH_SECRET). */
export function encryptOAuthPayload(payload: OAuthPayload, authSecret: string): string {
  return encryptSecret(JSON.stringify(payload), authSecret);
}

/** Decripta; expirado/adulterado/malformado → null (falha-fechada). */
export function decryptOAuthPayload(
  encoded: string,
  authSecret: string,
  now = Date.now(),
): OAuthPayload | null {
  const plain = decryptSecret(encoded, authSecret);
  if (plain === null) return null;
  try {
    const payload = JSON.parse(plain) as OAuthPayload;
    if (
      typeof payload.accessToken !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= now ||
      !Array.isArray(payload.numbers)
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Resolve o número escolhido NO PAYLOAD (fonte de verdade do servidor) —
 * o cliente envia só o phoneNumberId; token/WABA/display vêm do payload,
 * nunca do formulário.
 */
export function resolveOAuthNumber(
  payload: OAuthPayload,
  phoneNumberId: string,
): DiscoveredWhatsAppNumber | null {
  return payload.numbers.find((number) => number.phoneNumberId === phoneNumberId) ?? null;
}
