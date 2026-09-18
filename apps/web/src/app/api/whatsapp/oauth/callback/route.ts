// ─── Callback do OAuth "Entrar com Facebook" (Fase 9) ─────────────
// A Meta redireciona para cá com ?code=&state= (ou ?error= se o usuário
// negou). Ordem deliberada (barato → caro): state (CSRF) → sessão →
// papel → assinatura antecipada → rate limit → denied → troca do code →
// token long-lived (FATAL: o curto quebraria a conexão em horas) →
// descoberta dos números → 0: aviso / 1: conecta NA HORA / >1: cookie
// encriptado + página de escolha.
//
// Segurança: o code NUNCA é logado (request.url carrega o code na query
// — só logamos erros sanitizados das libs); redirects com motivos FIXOS
// (nunca echo de erro); o cookie só nasce DEPOIS de tudo validado.

import { revalidatePath } from 'next/cache';
import { NextResponse } from 'next/server';
import { prisma } from '@smartatende/database';

import { canManageTenant } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { FixedWindowRateLimitError, enforceFixedWindowRateLimit } from '@/lib/rate-limit-service';
import { NoActiveSubscriptionError, hasActiveSubscription } from '@/lib/subscription';
import { WhatsAppLimitReachedError, isUniqueViolation } from '@/lib/whatsapp/connection';
import { connectWhatsAppNumber } from '@/lib/whatsapp/connect';
import { discoverWhatsAppNumbers } from '@/lib/whatsapp/discovery';
import { WhatsAppGraphApiError } from '@/lib/whatsapp/graph';
import { metaAppCredentials } from '@/lib/whatsapp/meta-app';
import {
  capOAuthNumbers,
  encryptOAuthPayload,
  exchangeCodeForAccessToken,
  exchangeForLongLivedToken,
  verifyOAuthState,
  OAUTH_COOKIE_TTL_MS,
} from '@/lib/whatsapp/oauth';
import { setOAuthCookie } from '@/lib/whatsapp/oauth-cookie';

export const dynamic = 'force-dynamic';

/** Trocas de code por usuário (cada uma custa chamadas à Meta). */
const OAUTH_EXCHANGE_LIMIT = 10;
const OAUTH_EXCHANGE_WINDOW_SECONDS = 3600;

function baseUrl(): string {
  return process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '';
}

function oauthBase(): string {
  return baseUrl().replace(/\/+$/, '');
}

function redirectTo(path: string): NextResponse {
  const response = NextResponse.redirect(`${oauthBase()}${path}`);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

/** Falha mapeada: motivo FIXO (a página mostra texto amigável por código). */
function failRedirect(motivo: string): NextResponse {
  return redirectTo(`/painel/integracoes?oauth=erro&motivo=${motivo}`);
}

export async function GET(request: Request): Promise<NextResponse> {
  // 1. Query — o code NUNCA é logado (o request.url o carrega).
  const url = new URL(request.url);
  const stateParam = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const metaError = url.searchParams.get('error');

  // 2. State (CSRF barato, antes de tocar banco/sessão).
  const authSecret = process.env.AUTH_SECRET;
  if (!stateParam || !authSecret || !verifyOAuthState(stateParam, authSecret)) {
    return failRedirect('estado');
  }

  // 3. Sessão.
  const user = await getCurrentUser();
  if (!user) return redirectTo('/entrar');

  // 4. Papel — MEMBER não conecta integrações.
  if (!canManageTenant(user.tenant.role)) return failRedirect('permissao');

  // 5. Assinatura antecipada (o limite fica na transação do connect —
  // TOCTOU coberto pelo gate autoritativo de connection.ts).
  if (!(await hasActiveSubscription(user.tenant.id))) return failRedirect('plano');

  // 6. Rate limit do exchange.
  try {
    await enforceFixedWindowRateLimit(
      `whatsapp.oauth.exchange.${user.id}`,
      OAUTH_EXCHANGE_LIMIT,
      OAUTH_EXCHANGE_WINDOW_SECONDS,
    );
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) return failRedirect('limite_tentativas');
    throw error;
  }

  // 7. Usuário negou no dialog da Meta.
  if (metaError) return redirectTo('/painel/integracoes?oauth=denied');

  // 8. Sem code (chegou direto na URL).
  if (!code) return failRedirect('codigo');

  const credentials = metaAppCredentials();
  if (!credentials) return failRedirect('config');

  // 9a. Troca do code — 400/401 = code inválido/expirado; rede distinta.
  let accessToken: string;
  try {
    const exchanged = await exchangeCodeForAccessToken({
      code,
      redirectUri: `${oauthBase()}/api/whatsapp/oauth/callback`,
      appId: credentials.appId,
      appSecret: credentials.appSecret,
    });
    accessToken = exchanged.accessToken;
  } catch (error) {
    if (error instanceof WhatsAppGraphApiError && (error.status === 400 || error.status === 401)) {
      return failRedirect('codigo');
    }
    if (error instanceof WhatsAppGraphApiError && (error.status === 0 || error.status === 408)) {
      return failRedirect('rede');
    }
    // Erros já sanitizados pelas libs (nunca code/secret).
    console.error('[whatsapp] falha na troca do token OAuth:', error);
    return failRedirect('token');
  }

  // 9b. Long-lived é FATAL: persistir o curto (~1-2h) quebraria a
  // conexão em horas, invisível até o webhook parar.
  try {
    const longLived = await exchangeForLongLivedToken({
      accessToken,
      appId: credentials.appId,
      appSecret: credentials.appSecret,
    });
    accessToken = longLived.accessToken;
  } catch (error) {
    console.error('[whatsapp] falha ao estender o token OAuth:', error);
    return failRedirect('token');
  }

  // 10. Descoberta (reusa a cadeia da Fase 7).
  let numbers;
  try {
    numbers = await discoverWhatsAppNumbers(
      accessToken,
      `${credentials.appId}|${credentials.appSecret}`,
    );
  } catch (error) {
    console.error('[whatsapp] falha na descoberta OAuth:', error);
    return failRedirect('interno');
  }
  if (!numbers || numbers.length === 0) {
    return redirectTo('/painel/integracoes?oauth=nenhum_numero');
  }

  const capped = capOAuthNumbers(numbers);

  try {
    // 1 número → conecta na hora ("clica e funciona"). >1 → picker.
    if (capped.length === 1) {
      const chosen = capped[0];
      if (!chosen) return failRedirect('interno');
      await connectWhatsAppNumber({
        tenantId: user.tenant.id,
        phoneNumberId: chosen.phoneNumberId,
        businessAccountId: chosen.businessAccountId,
        accessToken,
        ...(chosen.displayName ? { displayName: chosen.displayName } : {}),
        ...(chosen.displayPhoneNumber ? { phone: chosen.displayPhoneNumber } : {}),
        autoSubscribe: true,
      });
      await prisma.auditLog.create({
        data: {
          action: 'whatsapp.oauth.connection_created',
          userId: user.id,
          tenantId: user.tenant.id,
        },
      });
      revalidatePath('/painel/integracoes');
      return redirectTo('/painel/integracoes?oauth=ok');
    }

    // >1 número: cookie httpOnly encriptado (token + números) por 10 min.
    await setOAuthCookie(
      encryptOAuthPayload(
        { accessToken, exp: Date.now() + OAUTH_COOKIE_TTL_MS, numbers: capped },
        authSecret,
      ),
    );
    return redirectTo('/painel/integracoes/oauth');
  } catch (error) {
    if (error instanceof NoActiveSubscriptionError) return failRedirect('plano');
    if (error instanceof WhatsAppLimitReachedError) return failRedirect('limite');
    if (isUniqueViolation(error)) return failRedirect('duplicado');
    console.error('[whatsapp] falha ao conectar via OAuth:', error);
    return failRedirect('interno');
  }
}
