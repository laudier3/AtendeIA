/**
 * Segurança da rota de prévia de links (Feature 3, projeto `security`):
 * a prévia NUNCA sai do servidor para um usuário não autenticado/sem
 * permissão, host bloqueado pelo guard vira 422 traduzido (sem vazar o
 * destino), rate limit por tenant vira 429 e payload inválido não derruba
 * o handler. Fetch é um TRIPWIRE: o guard mockado registra chamadas —
 * qualquer caminho que tente rede real falha alto no assert.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

const guardMock = vi.hoisted(() => ({ safeFetchSiteHtml: vi.fn() }));
vi.mock('@/lib/sites/ssrf-guard', async (importOriginal) => {
  // SiteFetchError real (a rota faz instanceof) + fetch mockado.
  const original = await importOriginal<typeof import('@/lib/sites/ssrf-guard')>();
  return { ...original, safeFetchSiteHtml: guardMock.safeFetchSiteHtml };
});

import { prisma } from '@smartatende/database';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/painel/links/preview/route';
import { SiteFetchError } from '@/lib/sites/ssrf-guard';

const runId = randomUUID().slice(0, 8);

let tenantId = '';
let limitedTenantId = '';

function sessionFixture(id: string, role: string) {
  return {
    id: `user-${runId}`,
    name: 'User Teste',
    email: `preview-${runId}@teste.local`,
    tenant: {
      id,
      slug: `preview-${runId}`,
      name: 'Preview Tenant',
      role,
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function postRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/painel/links/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const PUBLIC_URL = `https://exemplo-${runId}.invalid/produto`;

beforeEach(() => {
  guardMock.safeFetchSiteHtml.mockReset();
});

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const [tenant, limited] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `preview-sec-a-${runId}`, name: 'Preview Sec A', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `preview-sec-b-${runId}`, name: 'Preview Sec B', planId: starter.id },
    }),
  ]);
  tenantId = tenant.id;
  limitedTenantId = limited.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, limitedTenantId] } } });
  await prisma.$disconnect();
});

describe('POST /api/painel/links/preview — segurança', () => {
  it('sem sessão → 401 e NENHUMA chamada ao guard', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    const response = await POST(postRequest({ url: PUBLIC_URL }));
    expect(response.status).toBe(401);
    expect(guardMock.safeFetchSiteHtml).not.toHaveBeenCalled();
  });

  it('papel sem gerência (MEMBER) → 403 e nenhuma chamada ao guard', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId, 'MEMBER'));
    const response = await POST(postRequest({ url: PUBLIC_URL }));
    expect(response.status).toBe(403);
    expect(guardMock.safeFetchSiteHtml).not.toHaveBeenCalled();
  });

  it('payload sem JSON → 400; url fora do schema → 400 (sem fetch)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId, 'OWNER'));
    const broken = await POST(postRequest('{{{não é json'));
    expect(broken.status).toBe(400);

    const badUrl = await POST(postRequest({ url: 'javascript:alert(1)' }));
    expect(badUrl.status).toBe(400);
    expect(guardMock.safeFetchSiteHtml).not.toHaveBeenCalled();
  });

  it('host bloqueado pelo guard → 422 traduzido, sem vazar o destino', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(tenantId, 'OWNER'));
    guardMock.safeFetchSiteHtml.mockRejectedValueOnce(
      new SiteFetchError('BLOCKED_HOST', 'ip 10.0.0.1 bloqueado'),
    );
    const response = await POST(postRequest({ url: 'https://interno.invalid/admin' }));
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: string };
    expect(body.error).toBe('O endereço aponta para um destino interno não permitido.');
    expect(body.error).not.toContain('10.0.0.1');
  });

  it('rate limit por tenant: a 11ª prévia na hora → 429', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture(limitedTenantId, 'OWNER'));
    guardMock.safeFetchSiteHtml.mockResolvedValue({
      finalUrl: PUBLIC_URL,
      html: '<html><head><title>Página</title></head></html>',
    });
    // URLs únicas furam o cache — cada uma consome cota do tenant.
    for (let attempt = 0; attempt < 10; attempt++) {
      const response = await POST(postRequest({ url: `${PUBLIC_URL}?n=${attempt}` }));
      expect(response.status).toBe(200);
    }
    const exhausted = await POST(postRequest({ url: `${PUBLIC_URL}?n=10` }));
    expect(exhausted.status).toBe(429);
  });
});
