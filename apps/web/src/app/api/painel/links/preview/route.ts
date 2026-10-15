// ─── Prévia de links — Feature 3 ────────────────────────────────────
// POST { url }: quando o dono cola uma URL num campo de campanha, o
// client pede a prévia AQUI (guard SSRF completo + rate limit por
// tenant + cache), nunca no navegador — bloqueia metadados internos
// (169.254.169.254), IPs privados e DNS rebinding. Erros traduzidos
// por código, como em sites/analyze.

import { NextRequest, NextResponse } from 'next/server';
import { siteAnalyzeSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import { previewLinkForTenant } from '@/lib/link-preview';
import { FixedWindowRateLimitError } from '@/lib/rate-limit-service';
import { SiteFetchError } from '@/lib/sites/ssrf-guard';

export const dynamic = 'force-dynamic';

const FETCH_ERROR_MESSAGES: Record<string, string> = {
  INVALID_URL: 'URL inválida.',
  NON_HTTPS: 'Este redirecionamento não é seguro e não pode ser seguido.',
  BLOCKED_HOST: 'O endereço aponta para um destino interno não permitido.',
  DNS_FAILED: 'Não foi possível encontrar este domínio.',
  TOO_MANY_REDIRECTS: 'O site redireciona demais; confira a URL.',
  TIMEOUT: 'O site demorou demais para responder. Tente de novo.',
  TOO_LARGE: 'A página é grande demais para gerar a prévia.',
  FETCH_FAILED: 'Não foi possível acessar o link. Confira a URL.',
};

export async function POST(request: NextRequest): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }
  if (!canManageTenant(user.tenant.role)) {
    return NextResponse.json(
      { error: 'Você não tem permissão para gerar prévias de links.' },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo inválido.' }, { status: 400 });
  }
  const parsed = siteAnalyzeSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0]?.message;
    return NextResponse.json({ error: first ?? 'URL inválida.' }, { status: 400 });
  }

  try {
    const preview = await previewLinkForTenant(user.tenant.id, parsed.data.url);
    return NextResponse.json(preview);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    if (error instanceof SiteFetchError) {
      // Diagnóstico de produção: mensagens internas não carregam URL
      // nem dados do usuário (só código de rede/status HTTP).
      console.error(`[links/preview] ${error.code}: ${error.message}`);
      return NextResponse.json(
        { error: FETCH_ERROR_MESSAGES[error.code] ?? 'Não foi possível acessar o link.' },
        { status: 422 },
      );
    }
    throw error; // 500 — detalhe vai para o log, nunca para o client
  }
}
