/**
 * Integração da criação de conexões (Fase 7): banco REAL, sem rede. O
 * verify token agora é GERADO no servidor (não há mais campo no
 * formulário): sai forte, é aceito pelo webhook (hash) e fica legível
 * pelo encriptado; o nome/telefone descobertos persistem para o card;
 * a VIEW nunca expõe secrets; o limite do plano e o gate de assinatura
 * continuam valendo; linhas antigas (só hash, sem encriptado) continuam
 * verificando.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * Mocks: apenas `server-only` (não-React), como nas demais suítes.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { prisma } from '@smartatende/database';
import { NoActiveSubscriptionError } from '@/lib/subscription';
import { decryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { connectWhatsAppNumber } from '@/lib/whatsapp/connect';
import {
  tokenExpiryState,
  WhatsAppLimitReachedError,
  createWhatsAppConnection,
  getWhatsAppConnections,
  markWebhookVerified,
} from '@/lib/whatsapp/connection';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';

let tenantId = '';
let noSubTenantId = '';

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para a criação de conexões.');
  }
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const tenant = await prisma.tenant.create({
    data: { slug: `wa-conn-${runId}`, name: 'WA Conn Tenant', planId: starter.id },
  });
  tenantId = tenant.id;
  await prisma.subscription.create({
    data: { tenantId, planId: starter.id, status: 'ACTIVE' },
  });

  const noSub = await prisma.tenant.create({
    data: { slug: `wa-conn-nosub-${runId}`, name: 'WA Conn No Sub', planId: starter.id },
  });
  noSubTenantId = noSub.id;
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, noSubTenantId] } } });
  await prisma.$disconnect();
});

/** Número único por teste (unique tenant+phoneNumberId no banco). */
function uniquePhone(suffix: string): string {
  return `55119${runId.slice(0, 8)}${suffix.slice(0, 2)}`;
}

describe('criação da conexão (Fase 7)', () => {
  it('gera o verify token no servidor, persiste nome/telefone e ativa pelo webhook', async () => {
    const created = await createWhatsAppConnection({
      tenantId,
      phoneNumberId: uniquePhone('a1'),
      businessAccountId: `12${runId.slice(0, 6)}9999`,
      accessToken: 'EAAG-token-de-teste',
      displayName: 'A Loja',
      phone: '5511999990000',
    });

    // Token forte gerado internamente (base64url de 24 bytes = 32 chars).
    expect(created.verifyToken).toMatch(/^[A-Za-z0-9_-]{30,40}$/);

    // A view expõe o amigável e o encriptado para EXIBIÇÃO — nunca o
    // access token (nem encriptado) e nunca o verify token em claro.
    const view = await getWhatsAppConnections(tenantId);
    expect(view).toHaveLength(1);
    expect(view[0]?.displayName).toBe('A Loja');
    expect(view[0]?.phone).toBe('5511999990000');
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain('EAAG');
    expect(serialized).not.toContain(created.verifyToken);

    // O encriptado (para o botão copiar do painel) decripta no MESMO token.
    const plain = decryptSecret(view[0]?.verifyTokenEncrypted ?? '', AUTH_SECRET);
    expect(plain).toBe(created.verifyToken);

    // O webhook da Meta aceita o token gerado e ativa a conexão.
    expect(await markWebhookVerified(created.id, created.verifyToken)).toBe(true);
    const row = await prisma.whatsAppConnection.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.status).toBe('ACTIVE');
  });

  it('token errado não verifica e não muda o estado', async () => {
    const created = await prisma.whatsAppConnection.findFirstOrThrow({
      where: { tenantId },
    });
    await prisma.whatsAppConnection.update({
      where: { id: created.id },
      data: { status: 'PENDING_VERIFICATION', webhookVerifiedAt: null },
    });

    expect(await markWebhookVerified(created.id, 'token-errado-123')).toBe(false);
    const row = await prisma.whatsAppConnection.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.status).toBe('PENDING_VERIFICATION');
  });

  it('linha antiga (só hash, sem encriptado) continua verificando e não mostra token', async () => {
    const legacyToken = `verify-legado-${runId}`;
    const legacy = await prisma.whatsAppConnection.create({
      data: {
        tenantId,
        phoneNumberId: uniquePhone('b2'),
        businessAccountId: `12${runId.slice(0, 6)}8888`,
        accessTokenEncrypted: 'v1.legado',
        verifyTokenHash: hashVerifyToken(legacyToken),
      },
    });

    expect(await markWebhookVerified(legacy.id, legacyToken)).toBe(true);
    const view = await getWhatsAppConnections(tenantId);
    const legacyView = view.find((connection) => connection.id === legacy.id);
    expect(legacyView?.verifyTokenEncrypted).toBeNull();
  });

  it('limite de números do plano (STARTER = 1) bloqueia conexão nova', async () => {
    await expect(
      createWhatsAppConnection({
        tenantId,
        phoneNumberId: uniquePhone('c3'),
        businessAccountId: `12${runId.slice(0, 6)}7777`,
        accessToken: 'EAAG-token-de-teste-2',
      }),
    ).rejects.toBeInstanceOf(WhatsAppLimitReachedError);
  });

  it('tenant sem assinatura ativa → NoActiveSubscriptionError (nada persiste)', async () => {
    await expect(
      createWhatsAppConnection({
        tenantId: noSubTenantId,
        phoneNumberId: uniquePhone('d4'),
        businessAccountId: `12${runId.slice(0, 6)}6666`,
        accessToken: 'EAAG-token-de-teste-3',
      }),
    ).rejects.toBeInstanceOf(NoActiveSubscriptionError);

    const count = await prisma.whatsAppConnection.count({
      where: { tenantId: noSubTenantId },
    });
    expect(count).toBe(0);
  });
});

describe('expiração do token via debug_token (Fase 9)', () => {
  const ORIGINAL_APP_ID = process.env.WHATSAPP_APP_ID;
  const ORIGINAL_APP_SECRET = process.env.WHATSAPP_APP_SECRET;
  const APP_ID = '123456789012345';
  const ACCESS_TOKEN = 'EAAG-token-com-expiracao';

  let expiryTenantId = '';

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  beforeAll(async () => {
    const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
    const tenant = await prisma.tenant.create({
      data: { slug: `wa-conn-exp-${runId}`, name: 'WA Conn Expiry', planId: starter.id },
    });
    expiryTenantId = tenant.id;
    await prisma.subscription.create({
      data: { tenantId: expiryTenantId, planId: starter.id, status: 'ACTIVE' },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    if (ORIGINAL_APP_ID !== undefined) process.env.WHATSAPP_APP_ID = ORIGINAL_APP_ID;
    else delete process.env.WHATSAPP_APP_ID;
    if (ORIGINAL_APP_SECRET !== undefined) process.env.WHATSAPP_APP_SECRET = ORIGINAL_APP_SECRET;
    else delete process.env.WHATSAPP_APP_SECRET;

    await prisma.tenant.deleteMany({ where: { id: expiryTenantId } });
  });

  it('com credenciais do app: expires_at do debug_token persiste na linha e sai na view', async () => {
    await prisma.whatsAppConnection.deleteMany({ where: { tenantId: expiryTenantId } });
    // Segundos INTEIROS (a Meta devolve expires_at em s; o TIMESTAMP(3)
    // não guarda fração de ms — montar a expectativa da mesma fonte).
    const expiresSeconds = Math.floor(Date.now() / 1000) + 5_184_000; // ~60 dias
    const expiresMs = expiresSeconds * 1000;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/debug_token')) {
          return jsonResponse({ data: { expires_at: expiresSeconds } });
        }
        if (url.includes('/subscriptions') || url.includes('/subscribed_apps')) {
          return jsonResponse({ success: true });
        }
        return jsonResponse({ error: { message: 'caminho não previsto no stub' } }, 500);
      }),
    );
    process.env.WHATSAPP_APP_ID = APP_ID;
    process.env.WHATSAPP_APP_SECRET = 'secret-teste';

    const result = await connectWhatsAppNumber({
      tenantId: expiryTenantId,
      phoneNumberId: uniquePhone('e5'),
      businessAccountId: `12${runId.slice(0, 6)}5555`,
      accessToken: ACCESS_TOKEN,
      autoSubscribe: true,
    });

    const row = await prisma.whatsAppConnection.findUniqueOrThrow({
      where: { id: result.connection.id },
    });
    expect(row.tokenExpiresAt?.getTime()).toBe(expiresMs);

    // A view expõe a data (para o aviso do painel), nunca o token de acesso.
    const view = await getWhatsAppConnections(expiryTenantId);
    expect(view[0]?.tokenExpiresAt?.getTime()).toBe(expiresMs);
    expect(JSON.stringify(view)).not.toContain('EAAG');
  });

  it('debug_token sem expires_at → null (nunca inventamos data)', async () => {
    await prisma.whatsAppConnection.deleteMany({ where: { tenantId: expiryTenantId } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/debug_token')) {
          return jsonResponse({ data: { granular_scopes: [] } });
        }
        return jsonResponse({ error: { message: 'caminho não previsto no stub' } }, 500);
      }),
    );
    process.env.WHATSAPP_APP_ID = APP_ID;
    process.env.WHATSAPP_APP_SECRET = 'secret-teste';

    const result = await connectWhatsAppNumber({
      tenantId: expiryTenantId,
      phoneNumberId: uniquePhone('f6'),
      businessAccountId: `12${runId.slice(0, 6)}4444`,
      accessToken: 'EAAG-token-sem-data',
      autoSubscribe: false,
    });

    const row = await prisma.whatsAppConnection.findUniqueOrThrow({
      where: { id: result.connection.id },
    });
    expect(row.tokenExpiresAt).toBeNull();
  });
});

describe('tokenExpiryState (puro)', () => {
  const now = 1_800_000_000_000;

  it('sem data → ok; data futura distante → ok', () => {
    expect(tokenExpiryState(null, now)).toBe('ok');
    expect(tokenExpiryState(new Date(now + 30 * 24 * 60 * 60_000), now)).toBe('ok');
  });

  it('no passado → expired; até 7 dias → expiring-soon', () => {
    expect(tokenExpiryState(new Date(now - 1), now)).toBe('expired');
    expect(tokenExpiryState(new Date(now), now)).toBe('expired');
    expect(tokenExpiryState(new Date(now + 7 * 24 * 60 * 60_000), now)).toBe('expiring-soon');
  });
});
