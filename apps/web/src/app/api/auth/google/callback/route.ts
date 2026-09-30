// ─── Callback do login com Google ─────────────────────────────────
// O Google redireciona para cá com ?code=&state= (ou ?error= se negou).
// Ordem barato → caro: state (CSRF) → denied → credenciais → troca do
// code → userinfo → rate limit → negócio (login/cadastro/vínculo) →
// sessão NORMAL do sistema (mesma Session do login por senha — não é
// autenticação paralela) → redirect.
//
// Segurança: o code NUNCA é logado (request.url o carrega — não logamos
// a URL); redirects com motivos FIXOS (nunca echo de erro); o vínculo
// automático por e-mail exige confirmação local (anti-hijack); o mode
// 'link' revalida o userId do state contra a sessão do cookie.

import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { prisma } from '@smartatende/database';

import { attributeReferralOnSignup } from '@/lib/affiliate/affiliate-core';
import { REFERRAL_COOKIE } from '@/lib/affiliate/referral-cookie';
import { createSession, getClientIp, getCurrentUser } from '@/lib/auth';
import {
  exchangeCodeForTokens,
  fetchGoogleUserInfo,
  googleOAuthCredentials,
  GoogleOAuthApiError,
} from '@/lib/auth/google';
import { linkGoogleToUser, loginWithGoogleUser } from '@/lib/auth/google-callback';
import { getBaseUrl } from '@/lib/email/config';
import { sendEmail } from '@/lib/email/service';
import { verifyOAuthState } from '@/lib/oauth-state';
import { AuthRateLimitError, checkAuthRateLimit } from '@/lib/rate-limit';
import { syncThemeCookieOnLogin } from '@/lib/theme';

export const dynamic = 'force-dynamic';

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

/** Falha no login: motivo FIXO — /entrar ou /registrar mostram texto por código. */
function loginFailRedirect(motivo: string, redirectBase: string, planCode?: string): NextResponse {
  const plano = redirectBase === '/registrar' && planCode ? `&plano=${planCode}` : '';
  return redirectTo(`${redirectBase}?google=${motivo}${plano}`);
}

/** Falha na vinculação: motivo FIXO — o /painel/configuracoes mostra. */
function linkFailRedirect(motivo: string): NextResponse {
  return redirectTo(`/painel/configuracoes?google=${motivo}`);
}

/** Código de plano aceito no state (revalidado no banco depois — defesa). */
const PLAN_CODE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export async function GET(request: Request): Promise<NextResponse> {
  // 1. Query — o code NUNCA é logado (o request.url o carrega).
  const url = new URL(request.url);
  const stateParam = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const googleError = url.searchParams.get('error');

  // 2. State (CSRF barato, antes de tocar banco/sessão) + mode + origem.
  // O redirectBase tem allowlist de 2 valores (defesa em profundidade —
  // o state é emitido pelo próprio servidor, mas nunca redirecionar para
  // string livre).
  const authSecret = process.env.AUTH_SECRET;
  if (!stateParam || !authSecret) return loginFailRedirect('estado', '/entrar');
  const state = verifyOAuthState(stateParam, authSecret);
  if (state === null) return loginFailRedirect('estado', '/entrar');
  const mode = state.mode === 'link' ? 'link' : 'login';
  const redirectBase = state.redirectBase === '/registrar' ? '/registrar' : '/entrar';
  const planCode =
    typeof state.planCode === 'string' && PLAN_CODE_RE.test(state.planCode)
      ? state.planCode
      : undefined;

  // 3. Usuário negou no dialog do Google.
  if (googleError) {
    return mode === 'link'
      ? linkFailRedirect('negado')
      : loginFailRedirect('negado', redirectBase, planCode);
  }

  // 4. Sem code (chegou direto na URL).
  if (!code) {
    return mode === 'link'
      ? linkFailRedirect('codigo')
      : loginFailRedirect('codigo', redirectBase, planCode);
  }

  const credentials = googleOAuthCredentials();
  if (!credentials) {
    return mode === 'link'
      ? linkFailRedirect('config')
      : loginFailRedirect('config', redirectBase, planCode);
  }

  // 5. Troca do code (400/401 = code inválido/expirado; rede distinta).
  let info;
  try {
    const exchanged = await exchangeCodeForTokens({
      code,
      redirectUri: `${oauthBase()}/api/auth/google/callback`,
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
    });
    info = await fetchGoogleUserInfo(exchanged.accessToken);
  } catch (error) {
    if (error instanceof GoogleOAuthApiError && (error.status === 400 || error.status === 401)) {
      return mode === 'link'
        ? linkFailRedirect('codigo')
        : loginFailRedirect('codigo', redirectBase, planCode);
    }
    if (error instanceof GoogleOAuthApiError && (error.status === 0 || error.status === 408)) {
      return mode === 'link'
        ? linkFailRedirect('rede')
        : loginFailRedirect('rede', redirectBase, planCode);
    }
    // Erros já sanitizados pela lib (nunca code/secret/token).
    console.error('[google] falha no OAuth:', error);
    return mode === 'link'
      ? linkFailRedirect('interno')
      : loginFailRedirect('interno', redirectBase, planCode);
  }

  // 6. Defensivo: sem e-mail verificado pelo Google não há conta (o sub
  // existe, mas a identidade de e-mail não pode ser confirmada).
  if (!info.emailVerified) {
    return mode === 'link'
      ? linkFailRedirect('email-nao-verificado')
      : loginFailRedirect('email-nao-verificado', redirectBase, planCode);
  }

  // 7. Rate limit por e-mail+IP (mesma política do login por senha).
  const ip = await getClientIp();
  try {
    await checkAuthRateLimit('login', info.email, ip);
  } catch (error) {
    if (error instanceof AuthRateLimitError) {
      return mode === 'link'
        ? linkFailRedirect('limite')
        : loginFailRedirect('limite', redirectBase, planCode);
    }
    throw error;
  }

  if (mode === 'link') {
    // 8a. Vinculação: o state carrega o userId; a sessão do cookie precisa
    // bater (defesa em profundidade — o state não é um login).
    const user = await getCurrentUser();
    if (!user || user.id !== state.userId) return linkFailRedirect('estado');

    const result = await linkGoogleToUser(user.id, info);
    if (result === 'taken') return linkFailRedirect('ja-vinculado');

    await prisma.auditLog.create({
      data: { action: 'user.link_google', userId: user.id, tenantId: user.tenant.id },
    });
    return redirectTo('/painel/configuracoes?google=vinculado');
  }

  // 8b. Login/cadastro: usuário pelo googleId → login; e-mail confirmado
  // localmente → vincula e loga; senão cria usuário + empresa (o plano
  // veio do state quando o fluxo partiu do registrar; senão STARTER).
  let outcome;
  try {
    outcome = await loginWithGoogleUser(info, planCode);
  } catch (error) {
    console.error('[google] falha no login/cadastro:', error);
    return loginFailRedirect('interno', redirectBase, planCode);
  }
  if (outcome.kind === 'email-conflict')
    return loginFailRedirect('email-pendente', redirectBase, planCode);
  if (outcome.kind === 'blocked') return loginFailRedirect('bloqueado', redirectBase, planCode);

  await prisma.auditLog.create({
    data: {
      action: outcome.created ? 'user.register' : 'user.login',
      userId: outcome.userId,
      ...(outcome.tenantId ? { tenantId: outcome.tenantId } : {}),
      ip,
      metadata: { method: 'google' },
    },
  });

  if (outcome.created) {
    // Atribuição de indicação (spec §13/§15): mesmo fluxo do cadastro por
    // senha — afiliado vem SÓ do cookie assinado, nunca de campo.
    const cookieStore = await cookies();
    const referralCookie = cookieStore.get(REFERRAL_COOKIE)?.value ?? null;
    if (referralCookie) {
      await attributeReferralOnSignup({
        userId: outcome.userId,
        tenantId: outcome.tenantId,
        cookieValue: referralCookie,
        authSecret,
      }).catch((error: unknown) => {
        console.error('[affiliate] falha na atribuição de indicação:', error);
      });
    }

    // Boas-vindas como no cadastro normal — o envio nunca bloqueia o login.
    void sendEmail({
      template: 'welcome',
      data: { name: info.name, panelLink: `${getBaseUrl()}/painel` },
      to: info.email,
      tenantId: outcome.tenantId,
      userId: outcome.userId,
    });
  }

  await createSession(outcome.userId);
  await syncThemeCookieOnLogin(outcome.userId);
  // Indicação consumida (ou inválida): o cookie sai do navegador — outro
  // cadastro no mesmo browser não herda a atribuição por acidente.
  const response = redirectTo('/painel');
  response.cookies.delete(REFERRAL_COOKIE);
  return response;
}
