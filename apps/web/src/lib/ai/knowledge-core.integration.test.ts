/**
 * Conhecimento da IA (evolução da IA, spec §5): banco REAL, sem rede.
 * Cobre a camada de dados do editor (FAQ e políticas/regras do painel) e
 * as server actions: replace completo escopado por tenant, políticas NÃO
 * tocam itens INFO do formulário de empresa, permissão revalidada no
 * servidor e auditoria knowledge.update sem PII.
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
import { saveFaqAction, savePoliciesAction } from '@/app/actions/knowledge';
import {
  listFaqItems,
  listPolicyItems,
  saveFaqItems,
  savePolicyItems,
} from '@/lib/ai/knowledge-core';

const runId = randomUUID().slice(0, 8);
let tenantId = '';
let userId = '';
let agentUserId = '';

function sessionFixture(role: string) {
  return {
    id: userId,
    name: 'User Teste',
    email: `know-${runId}@teste.local`,
    tenant: {
      id: tenantId,
      slug: `know-${runId}`,
      name: 'Know Tenant',
      role,
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function formDataWith(itemsJson: unknown): FormData {
  const form = new FormData();
  form.set('itemsJson', JSON.stringify(itemsJson));
  return form;
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `know-${runId}`, name: 'Know Tenant', planId: starter.id },
  });
  tenantId = tenant.id;

  const user = await prisma.user.create({
    data: { email: `know-${runId}@teste.local`, name: 'User Teste' },
  });
  userId = user.id;
  await prisma.userTenant.create({ data: { userId, tenantId, role: 'OWNER' } });

  const agentUser = await prisma.user.create({
    data: { email: `know-agent-${runId}@teste.local`, name: 'User Agent' },
  });
  agentUserId = agentUser.id;
  await prisma.userTenant.create({ data: { userId: agentUserId, tenantId, role: 'AGENT' } });
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: tenantId } }); // cascade limpa tudo
  await prisma.user.deleteMany({ where: { id: { in: [userId, agentUserId] } } });
  await prisma.$disconnect();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('knowledge-core (camada de dados)', () => {
  it('listFaqItems: só ativas, na ordem do sortOrder', async () => {
    await prisma.faqItem.createMany({
      data: [
        { tenantId, question: 'B?', answer: 'B', active: true, sortOrder: 1 },
        { tenantId, question: 'A?', answer: 'A', active: true, sortOrder: 0 },
        { tenantId, question: 'Escondida?', answer: 'X', active: false, sortOrder: 0 },
      ],
    });
    const items = await listFaqItems(tenantId);
    expect(items).toEqual([
      { question: 'A?', answer: 'A' },
      { question: 'B?', answer: 'B' },
    ]);
  });

  it('saveFaqItems: replace completo escopado pelo tenant', async () => {
    await saveFaqItems(tenantId, [
      { question: 'Qual o horário?', answer: 'Das 9h às 18h.' },
      { question: 'Aceita cartão?', answer: 'Sim.' },
    ]);
    const items = await listFaqItems(tenantId);
    expect(items.map((item) => item.question)).toEqual(['Qual o horário?', 'Aceita cartão?']);
    // sortOrder segue a ordem do formulário (0, 1, …).
    const rows = await prisma.faqItem.findMany({
      where: { tenantId },
      orderBy: { sortOrder: 'asc' },
    });
    expect(rows.map((row) => row.sortOrder)).toEqual([0, 1]);
    expect(rows.every((row) => row.active)).toBe(true);
  });

  it('saveFaqItems com lista vazia limpa a FAQ', async () => {
    await saveFaqItems(tenantId, []);
    expect(await listFaqItems(tenantId)).toEqual([]);
  });

  it('listPolicyItems: só POLICY/RULE ordenadas; savePolicyItems substitui SÓ POLICY/RULE e preserva INFO do formulário de empresa', async () => {
    await prisma.agentKnowledgeItem.createMany({
      data: [
        {
          tenantId,
          kind: 'INFO',
          title: 'Endereço',
          content: 'Rua X, 123',
          active: true,
          sortOrder: 0,
        },
        {
          tenantId,
          kind: 'POLICY',
          title: 'Troca',
          content: 'Em até 7 dias.',
          active: true,
          sortOrder: 1,
        },
        {
          tenantId,
          kind: 'RULE',
          title: 'Prazo',
          content: '48h úteis.',
          active: true,
          sortOrder: 0,
        },
      ],
    });

    expect(await listPolicyItems(tenantId)).toEqual([
      { title: 'Prazo', content: '48h úteis.' },
      { title: 'Troca', content: 'Em até 7 dias.' },
    ]);

    await savePolicyItems(tenantId, [
      { title: 'Pagamento', content: 'Pix ou cartão.' },
      { title: 'Cancelamento', content: 'Até 24h antes.' },
    ]);

    const after = await prisma.agentKnowledgeItem.findMany({
      where: { tenantId },
      orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }],
    });
    // INFO do formulário de empresa INTACTA; POLICY/RULE viram RULE.
    // (kind asc segue a ordem do enum Postgres: POLICY < RULE < INFO.)
    expect(after.map((item) => [item.kind, item.title])).toEqual([
      ['RULE', 'Pagamento'],
      ['RULE', 'Cancelamento'],
      ['INFO', 'Endereço'],
    ]);
  });

  it('isolamento: dados de outro tenant nunca aparecem', async () => {
    const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
    const other = await prisma.tenant.create({
      data: { slug: `know-other-${runId}`, name: 'Know Other', planId: starter.id },
    });
    await prisma.faqItem.create({
      data: { tenantId: other.id, question: 'Secreta?', answer: 'S' },
    });
    expect((await listFaqItems(tenantId)).map((item) => item.question)).not.toContain('Secreta?');
    await prisma.tenant.deleteMany({ where: { id: other.id } });
  });
});

describe('server actions do conhecimento', () => {
  it('saveFaqAction: valida, persiste e audita knowledge.update {section}', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture('OWNER'));

    const result = await saveFaqAction(
      {},
      formDataWith([
        { question: 'Onde ficam?', answer: 'No centro.' },
        { question: 'Tem estacionamento?', answer: 'Sim, grátis.' },
      ]),
    );
    expect(result).toEqual({
      ok: true,
      message: 'FAQ salva. A IA já usa essas respostas no atendimento.',
    });
    expect((await listFaqItems(tenantId)).map((item) => item.question)).toEqual([
      'Onde ficam?',
      'Tem estacionamento?',
    ]);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId, action: 'knowledge.update' },
    });
    expect(audit.userId).toBe(userId);
    expect(audit.metadata).toEqual({ section: 'faq' }); // sem PII
  });

  it('savePoliciesAction: valida, persiste e audita {section: policies}', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture('OWNER'));

    const result = await savePoliciesAction(
      {},
      formDataWith([{ title: 'Horário comercial', content: 'Seg a sex, 9h–18h.' }]),
    );
    expect(result).toEqual({
      ok: true,
      message: 'Políticas salvas. A IA já as aplica no atendimento.',
    });

    const rows = await prisma.agentKnowledgeItem.findMany({
      where: { tenantId, kind: { in: ['POLICY', 'RULE'] } },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'RULE', title: 'Horário comercial' });

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        tenantId,
        action: 'knowledge.update',
        metadata: { path: ['section'], equals: 'policies' },
      },
    });
    expect(audit.userId).toBe(userId);
  });

  it('perfil sem permissão (AGENT) → recusado e NADA persiste', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture('AGENT'));
    const before = await prisma.faqItem.count({ where: { tenantId } });

    const result = await saveFaqAction(
      {},
      formDataWith([{ question: 'Invasão?', answer: 'Nope' }]),
    );
    expect(result).toEqual({
      message: 'Seu perfil não tem permissão para alterar configurações.',
    });
    expect(await prisma.faqItem.count({ where: { tenantId } })).toBe(before);
  });

  it('lista inválida (JSON quebrado / campos curtos demais) → erro amigável, sem escrita', async () => {
    authMock.getCurrentUser.mockResolvedValue(sessionFixture('OWNER'));

    const broken = await saveFaqAction(
      {},
      (() => {
        const form = new FormData();
        form.set('itemsJson', '{não é json');
        return form;
      })(),
    );
    expect(broken.errors).toEqual({ itemsJson: ['Lista inválida. Recarregue a página.'] });

    const short = await savePoliciesAction({}, formDataWith([{ title: 'x', content: '' }]));
    expect(short.errors?.itemsJson?.[0]).toContain('Revise as políticas');
  });

  it('sem sessão → mensagem de sessão expirada', async () => {
    authMock.getCurrentUser.mockResolvedValue(null);
    expect(await saveFaqAction({}, formDataWith([]))).toEqual({
      message: 'Sessão expirada. Entre novamente.',
    });
  });
});
