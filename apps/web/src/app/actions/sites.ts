'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@smartatende/database';
import { siteCreateSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { canManageTenant } from '@/lib/analytics';
import { FixedWindowRateLimitError } from '@/lib/rate-limit-service';
import { SiteFetchError } from '@/lib/sites/ssrf-guard';
import { createSite, deleteSite, rescanSite, SiteValidationError } from '@/lib/sites/store';

/**
 * Server Actions da biblioteca de sites (Fase 9). Tenant SEMPRE da
 * sessão (anti-IDOR); a oferta entra como URL e é revalidada contra a
 * análise do servidor (client nunca forja produto). Audit sem a URL
 * completa (PII) — só siteId/kind.
 */

export type SiteFormState = {
  errors?: Record<string, string[]>;
  message?: string;
  ok?: boolean;
};

const GENERIC_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';
const SITE_EXISTS = 'Este site já está na sua biblioteca.';
const FETCH_ERROR_MESSAGES: Record<string, string> = {
  INVALID_URL: 'URL inválida.',
  NON_HTTPS: 'Este redirecionamento não é seguro e não pode ser seguido.',
  BLOCKED_HOST: 'O endereço aponta para um destino interno não permitido.',
  DNS_FAILED: 'Não foi possível encontrar este domínio.',
  TOO_MANY_REDIRECTS: 'O site redireciona demais; confira a URL.',
  TIMEOUT: 'O site demorou demais para responder. Tente de novo.',
  TOO_LARGE: 'A página é grande demais para analisar.',
  FETCH_FAILED: 'Não foi possível acessar o site. Confira a URL.',
};

function isUniqueError(error: unknown): boolean {
  return (error as { code?: string }).code === 'P2002';
}

export async function createSiteAction(
  _prevState: SiteFormState,
  formData: FormData,
): Promise<SiteFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Você não tem permissão para gerenciar sites.' };
  }

  const parsed = siteCreateSchema.safeParse({
    url: formData.get('url'),
    kind: formData.get('kind'),
    offerUrl: formData.get('offerUrl') || undefined,
  });
  if (!parsed.success) {
    return { errors: parsed.error.flatten().fieldErrors };
  }

  try {
    const site = await createSite(user.tenant.id, parsed.data);
    await prisma.auditLog.create({
      data: {
        action: 'site.create',
        userId: user.id,
        tenantId: user.tenant.id,
        // Sem PII: só o id e o tipo — nunca a URL completa.
        metadata: { siteId: site.id, kind: site.kind },
      },
    });
  } catch (error) {
    if (isUniqueError(error)) return { errors: { url: [SITE_EXISTS] } };
    if (error instanceof SiteValidationError) return { errors: { offerUrl: [error.message] } };
    if (error instanceof FixedWindowRateLimitError) return { message: error.message };
    if (error instanceof SiteFetchError) {
      return { errors: { url: [FETCH_ERROR_MESSAGES[error.code] ?? GENERIC_ERROR] } };
    }
    throw error;
  }

  revalidatePath('/painel/leads');
  return { ok: true, message: 'Site adicionado à biblioteca.' };
}

export async function rescanSiteAction(siteId: string): Promise<SiteFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Você não tem permissão para gerenciar sites.' };
  }

  try {
    const found = await rescanSite(user.tenant.id, siteId);
    if (!found) return { message: 'Site não encontrado.' };
    await prisma.auditLog.create({
      data: {
        action: 'site.rescan',
        userId: user.id,
        tenantId: user.tenant.id,
        metadata: { siteId },
      },
    });
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) return { message: error.message };
    if (error instanceof SiteFetchError) {
      return { message: FETCH_ERROR_MESSAGES[error.code] ?? GENERIC_ERROR };
    }
    throw error;
  }

  revalidatePath('/painel/leads');
  return { ok: true, message: 'Site reanalisado.' };
}

export async function deleteSiteAction(siteId: string): Promise<SiteFormState> {
  const user = await getCurrentUser();
  if (!user) return { message: 'Sessão expirada. Entre novamente.' };
  if (!canManageTenant(user.tenant.role)) {
    return { message: 'Você não tem permissão para gerenciar sites.' };
  }

  const found = await deleteSite(user.tenant.id, siteId);
  if (!found) return { message: 'Site não encontrado.' };
  await prisma.auditLog.create({
    data: {
      action: 'site.delete',
      userId: user.id,
      tenantId: user.tenant.id,
      metadata: { siteId },
    },
  });

  revalidatePath('/painel/leads');
  return { ok: true, message: 'Site removido da biblioteca.' };
}
