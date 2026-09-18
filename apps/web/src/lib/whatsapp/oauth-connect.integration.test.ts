/**
 * Fluxo OAuth "Entrar com Facebook" (Fase 9): as rotas /start e /callback
 * e a server action do picker com banco REAL (subscriptions/limites do
 * plano dentro da transação de connection.ts) e fetch SEMPRE stubado por
 * URL — nunca graph.facebook.com real. Asserta redirects por `location`,
 * cookie do picker pelo mock (payload decryptável), token encriptado na
 * linha do banco e audit de conexão.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * Mocks mínimos, padrão do repo: `server-only`, `@/lib/auth` (sessão
 * real é coberta pelo teste de login/security), `@/lib/whatsapp/oauth-
 * cookie` (único ponto next/headers), `@/lib/rate-limit-service` (janela
 * por usuário — aqui determinística), `next/cache` (revalidatePath fora
 * do runtime Next) e `next/navigation` (redirect → NEXT_REDIRECT).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

const oauthCookieMock = vi.hoisted(() => ({
  setOAuthCookie: vi.fn(async () => undefined),
  getOAuthCookie: vi.fn(async () => undefined as string | undefined),
  clearOAuthCookie: vi.fn(async () => undefined),
}));
vi.mock('@/lib/whatsapp/oauth-cookie', () => oauthCookieMock);

const rateLimitMock = vi.hoisted(() => {
  class FixedWindowRateLimitError extends Error {
    constructor(limit: number) {
      super(`Limite de ${limit} requisições neste período atingido.`);
      this.name = 'FixedWindowRateLimitError';
    }
  }
  return {
    FixedWindowRateLimitError,
    enforceFixedWindowRateLimit: vi.fn(async () => undefined),
  };
});
vi.mock('@/lib/rate-limit-service', () => rateLimitMock);

const nextCacheMock = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => nextCacheMock);

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

import { prisma } from '@smartatende/database';
import { connectOAuthNumberAction } from '@/app/actions/whatsapp-oauth';
import { GET as startGET } from '@/app/api/whatsapp/oauth/start/route';
import { GET as callbackGET } from '@/app/api/whatsapp/oauth/callback/route';
import { FixedWindowRateLimitError } from '@/lib/rate-limit-service';
import { decryptSecret, encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { type DiscoveredWhatsAppNumber } from '@/lib/whatsapp/discovery';
import { createOAuthState, decryptOAuthPayload, encryptOAuthPayload } from '@/lib/whatsapp/oauth';
import { clearOAuthCookie, setOAuthCookie } from '@/lib/whatsapp/oauth-cookie';

const runId = randomUUID().slice(0, 8);
// IDs da Meta são numéricos (a descoberta ignora o que não casar com
// ^\d{8,64}$) — parte numérica própria, separada do slug.
const metaDigits = String(Date.now() % 10_000_000_000).padStart(10, '0');

const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const APP_ID = '123456789012345';
const WABA_ID = `12${metaDigits}`;
const CODE = `code-${runId}`;
const SHORT_TOKEN = `EAAG-${metaDigits}-short`;
const LONG_TOKEN = `EAAG-${metaDigits}-long`;

const NUM_1: DiscoveredWhatsAppNumber = {
  phoneNumberId: `${WABA_ID}01`,
  businessAccountId: WABA_ID,
  displayName: 'A Loja',
  displayPhoneNumber: '5511987654321',
};
const NUM_2: DiscoveredWhatsAppNumber = {
  phoneNumberId: `${WABA_ID}02`,
  businessAccountId: WABA_ID,
  displayName: null,
  displayPhoneNumber: '5511977770000',
};
const NUM_3: DiscoveredWhatsAppNumber = {
  phoneNumberId: `${WABA_ID}03`,
  businessAccountId: WABA_ID,
  displayName: 'Filial Centro',
  displayPhoneNumber: '5511966660000',
};

const ORIGINAL_APP_ID = process.env.WHATSAPP_APP_ID;
const ORIGINAL_APP_URL = process.env.APP_URL;

let tenantMainId = '';
let tenantNoSubId = '';
let tenantProId = '';
let userId = '';

function base(): string {
  return (process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/+$/, '');
}

function session(tenantId: string, role = 'OWNER') {
  return {
    id: userId,
    name: 'User OAuth',
    email: `oauth-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `oauth-${runId}`,
      name: 'OAuth Tenant',
      role,
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function callbackUrl(query: Record<string, string>): string {
  return `http://localhost/api/whatsapp/oauth/callback?${new URLSearchParams(query).toString()}`;
}

function formDataFor(phoneNumberId: string): FormData {
  const form = new FormData();
  form.set('phoneNumberId', phoneNumberId);
  return form;
}

/** Fetch stubado por URL: exchange, long-lived, descoberta e webhook automático. */
function stubMetaFetch(
  scenario: {
    numbers?: DiscoveredWhatsAppNumber[];
    exchangeStatus?: number;
    longLivedStatus?: number;
  } = {},
): void {
  const numbers = scenario.numbers ?? [NUM_1];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const respond = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });

      if (url.includes('/oauth/access_token')) {
        if (method === 'POST') {
          if (scenario.exchangeStatus && scenario.exchangeStatus !== 200) {
            return respond(scenario.exchangeStatus, {
              error: { message: `Código de validação inválido: ${CODE}` },
            });
          }
          return respond(200, { access_token: SHORT_TOKEN });
        }
        if (scenario.longLivedStatus && scenario.longLivedStatus !== 200) {
          return respond(scenario.longLivedStatus, { error: { message: 'token inválido' } });
        }
        return respond(200, { access_token: LONG_TOKEN });
      }
      if (url.includes('/debug_token')) {
        return respond(200, {
          data: {
            granular_scopes: [{ scope: 'whatsapp_business_management', target_ids: [WABA_ID] }],
          },
        });
      }
      if (url.includes('/phone_numbers')) {
        return respond(200, {
          data: numbers.map((number) => ({
            id: number.phoneNumberId,
            display_phone_number: number.displayPhoneNumber,
            verified_name: number.displayName,
          })),
        });
      }
      if (url.includes('/subscriptions') || url.includes('/subscribed_apps')) {
        return respond(200, { success: true });
      }
      return respond(500, { error: { message: 'caminho não previsto no stub' } });
    }),
  );
}

beforeAll(async () => {
  if (!AUTH_SECRET || !process.env.WHATSAPP_APP_SECRET) {
    throw new Error(
      'AUTH_SECRET/WHATSAPP_APP_SECRET ausentes no .env — necessárias para o OAuth do WhatsApp.',
    );
  }
  // Determinístico: o fluxo usa o APP_ID/APP_URL daqui, não do .env da máquina.
  process.env.WHATSAPP_APP_ID = APP_ID;
  if (!process.env.APP_URL) process.env.APP_URL = 'https://app.test';

  const [starter, pro] = await Promise.all([
    prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } }),
    prisma.plan.findUniqueOrThrow({ where: { code: 'PRO' } }),
  ]);
  const [tenantMain, tenantNoSub, tenantPro, user] = await Promise.all([
    prisma.tenant.create({
      data: { slug: `oauth-${runId}`, name: 'OAuth Tenant', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `oauth-nosub-${runId}`, name: 'OAuth Sem Plano', planId: starter.id },
    }),
    prisma.tenant.create({
      data: { slug: `oauth-pro-${runId}`, name: 'OAuth Pro', planId: pro.id },
    }),
    prisma.user.create({
      data: { email: `oauth-${runId}@teste.local`, name: 'User OAuth', passwordHash: null },
    }),
  ]);
  tenantMainId = tenantMain.id;
  tenantNoSubId = tenantNoSub.id;
  tenantProId = tenantPro.id;
  userId = user.id;

  await Promise.all([
    prisma.subscription.create({
      data: { tenantId: tenantMainId, planId: starter.id, status: 'ACTIVE' },
    }),
    prisma.subscription.create({
      data: { tenantId: tenantProId, planId: pro.id, status: 'ACTIVE' },
    }),
  ]);
});

afterAll(async () => {
  if (ORIGINAL_APP_ID !== undefined) process.env.WHATSAPP_APP_ID = ORIGINAL_APP_ID;
  else delete process.env.WHATSAPP_APP_ID;
  if (ORIGINAL_APP_URL !== undefined) process.env.APP_URL = ORIGINAL_APP_URL;
  else delete process.env.APP_URL;

  const tenantIds = [tenantMainId, tenantNoSubId, tenantProId];
  await prisma.auditLog.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.subscription.deleteMany({ where: { tenantId: { in: tenantIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }); // cascade nas conexões
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  authMock.getCurrentUser.mockReset();
  rateLimitMock.enforceFixedWindowRateLimit.mockReset();
  nextCacheMock.revalidatePath.mockReset();
  oauthCookieMock.setOAuthCookie.mockReset();
  oauthCookieMock.getOAuthCookie.mockReset();
  oauthCookieMock.clearOAuthCookie.mockReset();

  authMock.getCurrentUser.mockResolvedValue(session(tenantMainId));
  rateLimitMock.enforceFixedWindowRateLimit.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /api/whatsapp/oauth/callback', () => {
  // Limite do STARTER é 1 — cada teste que conecta limpa as conexões antes.
  beforeEach(async () => {
    await prisma.whatsAppConnection.deleteMany({ where: { tenantId: tenantMainId } });
  });

  it('1 número descoberto → conecta na hora: linha com token decryptável, audit e ?oauth=ok, sem cookie', async () => {
    stubMetaFetch();
    const state = createOAuthState(AUTH_SECRET);

    const response = await callbackGET(new Request(callbackUrl({ code: CODE, state })));

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(`${base()}/painel/integracoes?oauth=ok`);

    const row = await prisma.whatsAppConnection.findFirstOrThrow({
      where: { tenantId: tenantMainId, phoneNumberId: NUM_1.phoneNumberId },
    });
    expect(decryptSecret(row.accessTokenEncrypted, AUTH_SECRET)).toBe(LONG_TOKEN);
    expect(row.displayName).toBe('A Loja');
    expect(row.phone).toBe('5511987654321');

    expect(
      await prisma.auditLog.findFirst({
        where: { action: 'whatsapp.oauth.connection_created', tenantId: tenantMainId },
      }),
    ).not.toBeNull();
    expect(setOAuthCookie).not.toHaveBeenCalled();
  });

  it('3 números → cookie com payload decryptável (≤10) e redirect para o picker, sem conectar', async () => {
    stubMetaFetch({ numbers: [NUM_1, NUM_2, NUM_3] });
    const state = createOAuthState(AUTH_SECRET);

    const response = await callbackGET(new Request(callbackUrl({ code: CODE, state })));

    expect(response.headers.get('location')).toBe(`${base()}/painel/integracoes/oauth`);
    expect(setOAuthCookie).toHaveBeenCalledTimes(1);

    const encoded = vi.mocked(setOAuthCookie).mock.calls[0]?.[0];
    expect(encoded).toBeTypeOf('string');
    const payload = decryptOAuthPayload(String(encoded), AUTH_SECRET);
    expect(payload?.accessToken).toBe(LONG_TOKEN);
    expect(payload?.numbers).toHaveLength(3);
    expect(payload?.exp).toBeGreaterThan(Date.now());
    expect(await prisma.whatsAppConnection.count({ where: { tenantId: tenantMainId } })).toBe(0);
  });

  it('negado no dialog (error=access_denied) → oauth=denied, sem nenhuma chamada à Meta', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const state = createOAuthState(AUTH_SECRET);

    const response = await callbackGET(new Request(callbackUrl({ error: 'access_denied', state })));

    expect(response.headers.get('location')).toBe(`${base()}/painel/integracoes?oauth=denied`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('state forjado → motivo=estado (CSRF barato, antes de tudo)', async () => {
    const response = await callbackGET(new Request(callbackUrl({ code: CODE, state: 'forjado' })));
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=erro&motivo=estado`,
    );
  });

  it('sem sessão → /entrar', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    const response = await callbackGET(
      new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
    );
    expect(response.headers.get('location')).toBe(`${base()}/entrar`);
  });

  it('MEMBER → motivo=permissao', async () => {
    authMock.getCurrentUser.mockResolvedValue(session(tenantMainId, 'MEMBER'));
    const response = await callbackGET(
      new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
    );
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=erro&motivo=permissao`,
    );
  });

  it('tenant sem assinatura → motivo=plano (antes de falar com a Meta)', async () => {
    authMock.getCurrentUser.mockResolvedValue(session(tenantNoSubId));
    const response = await callbackGET(
      new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
    );
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=erro&motivo=plano`,
    );
  });

  it('rate limit do exchange estourado → motivo=limite_tentativas', async () => {
    rateLimitMock.enforceFixedWindowRateLimit.mockRejectedValueOnce(
      new FixedWindowRateLimitError(10),
    );
    const response = await callbackGET(
      new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
    );
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=erro&motivo=limite_tentativas`,
    );
  });

  it('exchange recusado (400) → motivo=codigo, nada persistido', async () => {
    stubMetaFetch({ exchangeStatus: 400 });
    const response = await callbackGET(
      new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
    );
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=erro&motivo=codigo`,
    );
    expect(await prisma.whatsAppConnection.count({ where: { tenantId: tenantMainId } })).toBe(0);
  });

  it('long-lived falhou → motivo=token (FATAL — nunca persiste o curto)', async () => {
    stubMetaFetch({ longLivedStatus: 400 });
    const response = await callbackGET(
      new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
    );
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=erro&motivo=token`,
    );
    expect(await prisma.whatsAppConnection.count({ where: { tenantId: tenantMainId } })).toBe(0);
  });

  it('número já conectado → motivo=duplicado (P2002, PRO permite a 2ª tentativa)', async () => {
    await prisma.whatsAppConnection.create({
      data: {
        tenantId: tenantProId,
        phoneNumberId: NUM_1.phoneNumberId,
        businessAccountId: WABA_ID,
        accessTokenEncrypted: encryptSecret('EAAG-antigo', AUTH_SECRET),
        verifyTokenHash: hashVerifyToken('antigo'),
      },
    });
    authMock.getCurrentUser.mockResolvedValue(session(tenantProId));
    stubMetaFetch();

    const response = await callbackGET(
      new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
    );
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=erro&motivo=duplicado`,
    );
    expect(await prisma.whatsAppConnection.count({ where: { tenantId: tenantProId } })).toBe(1);
  });

  it('descoberta vazia → oauth=nenhum_numero (cliente precisa ter WABA)', async () => {
    stubMetaFetch({ numbers: [] });
    const response = await callbackGET(
      new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
    );
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=nenhum_numero`,
    );
  });

  it('sem credenciais do app no servidor → motivo=config', async () => {
    delete process.env.WHATSAPP_APP_ID;
    try {
      const response = await callbackGET(
        new Request(callbackUrl({ code: CODE, state: createOAuthState(AUTH_SECRET) })),
      );
      expect(response.headers.get('location')).toBe(
        `${base()}/painel/integracoes?oauth=erro&motivo=config`,
      );
    } finally {
      process.env.WHATSAPP_APP_ID = APP_ID;
    }
  });
});

describe('GET /api/whatsapp/oauth/start', () => {
  it('OWNER com credenciais → 307 para o dialog da Meta com state decryptável', async () => {
    const response = await startGET();

    expect(response.status).toBe(307);
    const location = response.headers.get('location') ?? '';
    expect(location.startsWith('https://www.facebook.com/v23.0/dialog/oauth?')).toBe(true);

    const url = new URL(location);
    expect(url.searchParams.get('client_id')).toBe(APP_ID);
    expect(url.searchParams.get('redirect_uri')).toBe(`${base()}/api/whatsapp/oauth/callback`);
    expect(url.searchParams.get('scope')).toContain('whatsapp_business_management');
    expect(url.searchParams.get('response_type')).toBe('code');

    const state = url.searchParams.get('state');
    const plain = state ? decryptSecret(state, AUTH_SECRET) : null;
    expect(plain).not.toBeNull();
    const payload = JSON.parse(String(plain)) as { exp: number; nonce: string };
    expect(payload.exp).toBeGreaterThan(Date.now());
    expect(typeof payload.nonce).toBe('string');
  });

  it('sem sessão → /entrar', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    const response = await startGET();
    expect(response.headers.get('location')).toBe(`${base()}/entrar`);
  });

  it('MEMBER → motivo=permissao', async () => {
    authMock.getCurrentUser.mockResolvedValue(session(tenantMainId, 'MEMBER'));
    const response = await startGET();
    expect(response.headers.get('location')).toBe(
      `${base()}/painel/integracoes?oauth=erro&motivo=permissao`,
    );
  });
});

describe('connectOAuthNumberAction (picker)', () => {
  beforeEach(async () => {
    // phoneNumberId é ÚNICO GLOBAL (Fase 9): além do próprio tenant,
    // limpa o fixture NUM_1 criado no teste de duplicidade acima — com a
    // constraint global ele bloquearia a conexão aqui (comportamento
    // CORRETO de produção; o teste de duplicidade é de outro describe).
    await prisma.whatsAppConnection.deleteMany({
      where: { OR: [{ tenantId: tenantMainId }, { phoneNumberId: NUM_1.phoneNumberId }] },
    });
    stubMetaFetch();
  });

  it('sem cookie válido → redirect expirado (fluxo recomeça)', async () => {
    oauthCookieMock.getOAuthCookie.mockResolvedValue(undefined);
    await expect(connectOAuthNumberAction({}, formDataFor(NUM_1.phoneNumberId))).rejects.toThrow(
      'NEXT_REDIRECT:/painel/integracoes?oauth=expirado',
    );
    expect(await prisma.whatsAppConnection.count({ where: { tenantId: tenantMainId } })).toBe(0);
  });

  it('phoneNumberId fora do payload → mensagem e nada criado (payload é a fonte de verdade)', async () => {
    oauthCookieMock.getOAuthCookie.mockResolvedValue(
      encryptOAuthPayload(
        { accessToken: LONG_TOKEN, exp: Date.now() + 600_000, numbers: [NUM_1] },
        AUTH_SECRET,
      ),
    );

    const result = await connectOAuthNumberAction({}, formDataFor('999999999999'));

    expect(result.message).toContain('Número não encontrado');
    expect(await prisma.whatsAppConnection.count({ where: { tenantId: tenantMainId } })).toBe(0);
    expect(clearOAuthCookie).not.toHaveBeenCalled();
  });

  it('sucesso → conexão (token decryptável), audit, clearOAuthCookie e redirect ?oauth=ok', async () => {
    oauthCookieMock.getOAuthCookie.mockResolvedValue(
      encryptOAuthPayload(
        { accessToken: LONG_TOKEN, exp: Date.now() + 600_000, numbers: [NUM_1] },
        AUTH_SECRET,
      ),
    );

    await expect(connectOAuthNumberAction({}, formDataFor(NUM_1.phoneNumberId))).rejects.toThrow(
      'NEXT_REDIRECT:/painel/integracoes?oauth=ok',
    );

    const row = await prisma.whatsAppConnection.findFirstOrThrow({
      where: { tenantId: tenantMainId, phoneNumberId: NUM_1.phoneNumberId },
    });
    expect(decryptSecret(row.accessTokenEncrypted, AUTH_SECRET)).toBe(LONG_TOKEN);

    expect(
      await prisma.auditLog.findFirst({
        where: { action: 'whatsapp.oauth.connection_created', tenantId: tenantMainId, userId },
      }),
    ).not.toBeNull();
    expect(clearOAuthCookie).toHaveBeenCalledTimes(1);
    expect(nextCacheMock.revalidatePath).toHaveBeenCalledWith('/painel/integracoes');
  });
});
