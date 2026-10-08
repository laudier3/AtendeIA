/**
 * Personalidade da IA (evolução da IA, spec §7): banco REAL, sem rede.
 * Cobre o upsert do agente ativo (get-or-create → update), a coerção do
 * tamanho de resposta e a server action do editor: validação zod,
 * emojis por checkbox, auditoria agent.update e permissão no servidor.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * Mocks mínimos: `server-only` (não-React), `next/cache` (revalidate é
 * do framework) e `@/lib/auth` (sessão vem do cookie).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

import { prisma } from '@smartatende/database';
import { saveAgentAction } from '@/app/actions/agent';
import { getOrCreateDefaultAgent, normalizeResponseLength, saveAgent } from '@/lib/ai/agent-store';

const runId = randomUUID().slice(0, 8);
let tenantId = '';
let userId = '';

function sessionFixture(role: string) {
  return {
    id: userId,
    name: 'User Teste',
    email: `agent-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `agent-${runId}`,
      name: 'Agent Tenant',
      role,
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function formDataWith(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

const VALID_FIELDS = {
  name: 'Lia',
  personality: 'atenciosa e empática',
  tone: 'profissional e acolhedor',
  language: 'pt-BR',
  objective: 'Tirar dúvidas sobre atendimento e agendar consultas.',
  responseLength: 'curto',
};

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `agent-${runId}`, name: 'Agent Tenant', planId: starter.id },
  });
  tenantId = tenant.id;

  const user = await prisma.user.create({
    data: { email: `agent-${runId}@teste.local`, name: 'User Teste' },
  });
  userId = user.id;
  await prisma.userTenant.create({ data: { userId, tenantId, role: 'OWNER' } });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } }); // cascade limpa tudo
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('agent-store', () => {
  it('getOrCreateDefaultAgent cria com defaults honestos a partir do nome da empresa', async () => {
    const agent = await getOrCreateDefaultAgent(tenantId, 'Clínica Vida');
    expect(agent.name).toBe('Assistente da Clínica Vida');
    expect(agent.language).toBe('pt-BR');
    expect(agent.useEmojis).toBe(true);
    expect(agent.responseLength).toBe('medio');

    // 2ª chamada devolve a MESMA linha (não duplica).
    const again = await getOrCreateDefaultAgent(tenantId, 'Clínica Vida');
    expect(again.id).toBe(agent.id);
    expect(await prisma.aIAgent.count({ where: { tenantId, active: true } })).toBe(1);
  });

  it('saveAgent faz UPDATE do agente ativo e grava emojis + tamanho', async () => {
    const saved = await saveAgent(tenantId, {
      name: 'Nina',
      personality: 'divertida',
      tone: 'casual',
      language: 'pt-BR',
      objective: 'Atender.',
      useEmojis: false,
      responseLength: 'longo',
    });
    expect(saved.name).toBe('Nina');
    expect(saved.useEmojis).toBe(false);
    expect(saved.responseLength).toBe('longo');

    const row = await prisma.aIAgent.findUniqueOrThrow({ where: { id: saved.id } });
    expect(row.personality).toBe('divertida');
    expect(await prisma.aIAgent.count({ where: { tenantId, active: true } })).toBe(1);
  });

  it('normalizeResponseLength: desconhecido cai no default medio', () => {
    expect(normalizeResponseLength('curto')).toBe('curto');
    expect(normalizeResponseLength('longo')).toBe('longo');
    expect(normalizeResponseLength('medio')).toBe('medio');
    expect(normalizeResponseLength('gigante')).toBe('medio');
  });
});

describe('saveAgentAction (editor de personalidade)', () => {
  it('valida, persiste via upsert e audita agent.update', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture('OWNER'));
    const form = formDataWith(VALID_FIELDS);
    form.set('useEmojis', 'on');

    const result = await saveAgentAction({}, form);
    expect(result).toEqual({
      ok: true,
      message: 'Personalidade salva. A IA já usa essas preferências.',
    });

    const agent = await prisma.aIAgent.findFirstOrThrow({
      where: { tenantId, active: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(agent.name).toBe('Lia');
    expect(agent.responseLength).toBe('curto');
    expect(agent.useEmojis).toBe(true);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId, action: 'agent.update' },
    });
    expect(audit.userId).toBe(userId);
  });

  it('checkbox ausente → useEmojis false (o FormData não tem o campo)', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture('OWNER'));
    const result = await saveAgentAction({}, formDataWith(VALID_FIELDS));
    expect(result.ok).toBe(true);

    const agent = await prisma.aIAgent.findFirstOrThrow({
      where: { tenantId, active: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(agent.useEmojis).toBe(false);
  });

  it('campos inválidos → fieldErrors e NADA muda', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture('OWNER'));
    const before = await prisma.aIAgent.findFirstOrThrow({
      where: { tenantId, active: true },
      orderBy: { createdAt: 'asc' },
    });

    const result = await saveAgentAction(
      {},
      formDataWith({ ...VALID_FIELDS, name: 'x', responseLength: 'imenso' }),
    );
    expect(result.errors?.name).toBeDefined();
    expect(result.errors?.responseLength).toBeDefined();

    const after = await prisma.aIAgent.findFirstOrThrow({
      where: { tenantId, active: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(after.name).toBe(before.name); // intocado
  });

  it('perfil sem permissão → recusado', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture('AGENT'));
    expect(await saveAgentAction({}, formDataWith(VALID_FIELDS))).toEqual({
      message: 'Seu perfil não tem permissão para alterar configurações.',
    });
  });

  it('sem sessão → sessão expirada', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    expect(await saveAgentAction({}, formDataWith(VALID_FIELDS))).toEqual({
      message: 'Sessão expirada. Entre novamente.',
    });
  });
});
