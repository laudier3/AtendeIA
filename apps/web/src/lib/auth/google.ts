// ─── Login com Google — OAuth 2.0 / OpenID Connect ────────────────
// Puro (sem server-only/next/*): o cliente autoriza no dialog do Google
// e o servidor troca o code por tokens + busca o perfil no endpoint
// userinfo (fonte de verdade). O identificador interno é o `sub` do
// OIDC — NUNCA confiar apenas no e-mail. client_secret nunca vai a
// logs nem à URL (só no corpo POST form-urlencoded).
//
// Peças:
//   - buildGoogleOAuthUrl   → URL do dialog (start/link)
//   - exchangeCodeForTokens → POST oauth2.googleapis.com/token
//   - fetchGoogleUserInfo   → GET openidconnect.googleapis.com/v1/userinfo
//   - parseIdTokenPayload   → decode do id_token (fallback do userinfo)
//   - googleOAuthCredentials → GOOGLE_CLIENT_ID/SECRET do servidor

/** Scopes OIDC mínimos: sub + e-mail + nome (+ foto no userinfo). */
const GOOGLE_SCOPES = 'openid email profile';

/** Erro do OAuth Google — mesmo contrato do graph.ts (status 0 = rede). */
export class GoogleOAuthApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'GoogleOAuthApiError';
    this.status = status;
  }
}

/** Sanitiza detalhe de erro — nunca vaza code/client_secret/token. */
function sanitizeGoogleError(message: string, code: string, clientSecret: string): string {
  let sanitized = message.replaceAll(clientSecret, '[secret]');
  if (code.length > 0) sanitized = sanitized.replaceAll(code, '[code]');
  return sanitized.replace(/ya29\.[A-Za-z0-9_-]{6,}/g, '[token]').slice(0, 200);
}

/** Lê o detalhe do erro do endpoint token (shape {error, error_description}). */
async function readTokenErrorDetail(
  response: Response,
  code: string,
  clientSecret: string,
): Promise<string | null> {
  try {
    const payload: unknown = await response.json();
    const message =
      (payload as { error_description?: unknown })?.error_description ??
      (payload as { error?: unknown })?.error;
    if (typeof message !== 'string' || message.length === 0) return null;
    return sanitizeGoogleError(message, code, clientSecret);
  } catch {
    return null;
  }
}

/**
 * URL do dialog de autorização do Google. `redirectUri` precisa bater
 * EXATAMENTE com o "Authorized redirect URIs" do OAuth client no Google
 * Cloud Console. `prompt=select_account` (link) força a escolha da conta.
 */
export function buildGoogleOAuthUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  promptSelectAccount?: boolean;
}): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    state: input.state,
    scope: GOOGLE_SCOPES,
    response_type: 'code',
  });
  if (input.promptSelectAccount) params.set('prompt', 'select_account');
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/**
 * Troca o code do dialog por tokens (access_token + id_token). POST
 * form-urlencoded (client_secret NUNCA em URL/query). Lança
 * GoogleOAuthApiError (0 rede / 408 timeout / status real + detalhe
 * sanitizado).
 */
export async function exchangeCodeForTokens(input: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  timeoutMs?: number;
}): Promise<{ accessToken: string; idToken: string }> {
  const timeoutMs = input.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const body = new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
      grant_type: 'authorization_code',
    });
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await readTokenErrorDetail(response, input.code, input.clientSecret);
      throw new GoogleOAuthApiError(
        detail ? `Google recusou a troca do code. (${detail})` : `Google recusou a troca do code.`,
        response.status,
      );
    }

    const payload = (await response.json()) as {
      access_token?: unknown;
      id_token?: unknown;
    };
    if (typeof payload.access_token !== 'string' || typeof payload.id_token !== 'string') {
      throw new GoogleOAuthApiError('Resposta do Google sem tokens.', 502);
    }
    return { accessToken: payload.access_token, idToken: payload.id_token };
  } catch (error) {
    if (error instanceof GoogleOAuthApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new GoogleOAuthApiError('Tempo esgotado ao falar com o Google.', 408);
    }
    throw new GoogleOAuthApiError('Falha de rede ao falar com o Google.', 0);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decodifica o payload do id_token (JWT) SEM verificar assinatura —
 * uso apenas como fallback quando o userinfo falha; a fonte de verdade
 * é o endpoint userinfo (resposta direta do Google sobre a conexão
 * HTTPS da troca do code). Nunca confiar em campo ausente.
 */
export function parseIdTokenPayload(idToken: string): Record<string, unknown> | null {
  const parts = idToken.split('.');
  const encoded = parts[1];
  if (!encoded) return null;
  try {
    const json = Buffer.from(encoded, 'base64url').toString('utf8');
    const payload = JSON.parse(json) as unknown;
    return typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export type GoogleUserInfo = {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string | null;
};

/**
 * Perfil do usuário no Google (endpoint userinfo) — sub/email/name/
 * picture com o access_token recém-trocado.
 */
export async function fetchGoogleUserInfo(
  accessToken: string,
  timeoutMs = 10_000,
): Promise<GoogleUserInfo> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new GoogleOAuthApiError(
        `Google recusou o perfil. (status ${response.status})`,
        response.status,
      );
    }
    const payload = (await response.json()) as Record<string, unknown>;
    const sub = payload['sub'];
    const email = payload['email'];
    if (typeof sub !== 'string' || sub.length === 0) {
      throw new GoogleOAuthApiError('Perfil do Google sem identificador (sub).', 502);
    }
    if (typeof email !== 'string' || email.length === 0) {
      throw new GoogleOAuthApiError('Perfil do Google sem e-mail.', 502);
    }
    return {
      sub,
      email: email.trim().toLowerCase(),
      emailVerified: payload['email_verified'] === true,
      name: typeof payload['name'] === 'string' && payload['name'].trim() ? payload['name'] : email,
      picture:
        typeof payload['picture'] === 'string' && payload['picture'].length > 0
          ? payload['picture']
          : null,
    };
  } catch (error) {
    if (error instanceof GoogleOAuthApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new GoogleOAuthApiError('Tempo esgotado ao falar com o Google.', 408);
    }
    throw new GoogleOAuthApiError('Falha de rede ao falar com o Google.', 0);
  } finally {
    clearTimeout(timer);
  }
}

/** Credenciais do app Google no servidor — ambas ou nada. */
export function googleOAuthCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}
