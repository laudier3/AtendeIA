/**
 * Server actions do editor da FAQ de suporte (/admin/faq): o gate
 * requireSuperAdmin é revalidado no SERVIDOR em CADA action (não-
 * SUPER_ADMIN é recusado via notFound e nada persiste), zod valida antes
 * do banco, as mutações tocam a tabela real (SupportFaqItem) com
 * auditoria (AuditLog) e invalidam a tag de leitura do chat (updateTag
 * 'support-faq' + revalidatePath '/admin/faq' — padrão desta versão do
 * Next). listSupportFaqItems (fonte do chat) devolve só ativas na ordem.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * Auth, next/navigation e next/cache mockados.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('@/lib/auth', () => authMock);

const navigationMock = vi.hoisted(() => ({
  redirect: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
vi.mock('next/navigation', () => navigationMock);

const cacheMock = vi.hoisted(() => ({ updateTag: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cacheMock);

import { prisma } from '@smartatende/database';
import {
  createSupportFaqAction,
  deleteSupportFaqAction,
  toggleSupportFaqActiveAction,
  updateSupportFaqAction,
} from '@/app/actions/support-faq';
import { listSupportFaqItems } from '@/lib/support-faq';

const runId = randomUUID().slice(0, 8);
const marker = `faq-actions-${runId}`;

let adminUserId = '';
let ownerUserId = '';
let tenantId = '';

function adminSession() {
  return {
    id: adminUserId,
    name: 'Admin FAQ',
    email: `${marker}-admin@teste.local`,
    globalRole: 'SUPER_ADMIN',
    tenant: {
      id: tenantId,
      slug: marker,
      name: 'FAQ Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function ownerSession() {
  return {
    id: ownerUserId,
    name: 'Owner FAQ',
    email: `${marker}-owner@teste.local`,
    globalRole: null,
    tenant: {
      id: tenantId,
      slug: marker,
      name: 'FAQ Tenant',
      role: 'OWNER',
      plan: { code: 'STARTER', name: 'Starter', priceCents: 9900, limits: {} },
    },
  };
}

function faqForm(question: string, answer: string, id?: string): FormData {
  const form = new FormData();
  if (id) form.set('id', id);
  form.set('question', question);
  form.set('answer', answer);
  return form;
}

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: marker, name: 'FAQ Tenant', planId: starter.id },
  });
  tenantId = tenant.id;
  const [admin, owner] = await Promise.all([
    prisma.user.create({
      data: {
        email: `${marker}-admin@teste.local`,
        name: 'Admin FAQ',
        passwordHash: null,
        globalRole: 'SUPER_ADMIN',
      },
    }),
    prisma.user.create({
      data: { email: `${marker}-owner@teste.local`, name: 'Owner FAQ', passwordHash: null },
    }),
  ]);
  adminUserId = admin.id;
  ownerUserId = owner.id;
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { userId: { in: [adminUserId, ownerUserId] } } });
  await prisma.supportFaqItem.deleteMany({ where: { question: { contains: marker } } });
  await prisma.user.deleteMany({ where: { id: { in: [adminUserId, ownerUserId] } } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
  await prisma.$disconnect();
});

describe('server actions da FAQ de suporte', () => {
  it('create: SUPER_ADMIN persiste (ativa, sortOrder no fim), audita e invalida tag+path', async () => {
    authMock.getCurrentUser.mockResolvedValue(adminSession());
    // A tabela é GLOBAL — o seed já ocupa os sortOrders iniciais.
    const maxBefore =
      (await prisma.supportFaqItem.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1;

    const state = await createSupportFaqAction(
      {},
      faqForm(`${marker} pergunta 1?`, 'Resposta da pergunta 1.'),
    );
    expect(state).toEqual({ ok: true, message: 'FAQ adicionada. O chat de suporte já a usa.' });

    const row = await prisma.supportFaqItem.findFirstOrThrow({
      where: { question: `${marker} pergunta 1?` },
    });
    expect(row.active).toBe(true);
    expect(row.sortOrder).toBe(maxBefore + 1); // entra no FIM da lista

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'admin.support_faq_created', userId: adminUserId },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.metadata).toEqual({ supportFaqId: row.id });

    expect(cacheMock.updateTag).toHaveBeenCalledWith('support-faq');
    expect(cacheMock.revalidatePath).toHaveBeenCalledWith('/admin/faq');
  });

  it('zod recusa pergunta curta → mensagem, sem persistir nem auditar', async () => {
    authMock.getCurrentUser.mockResolvedValue(adminSession());
    const auditsBefore = await prisma.auditLog.count({ where: { userId: adminUserId } });

    const state = await createSupportFaqAction({}, faqForm('ab', 'Resposta válida.'));
    expect(state).toEqual({ message: 'Pergunta muito curta (mín. 3 caracteres)' });
    expect(await prisma.supportFaqItem.count({ where: { question: 'ab' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { userId: adminUserId } })).toBe(auditsBefore);
  });

  it('create sem SUPER_ADMIN → notFound (gate) e nada persiste', async () => {
    authMock.getCurrentUser.mockResolvedValue(ownerSession());
    const rowsBefore = await prisma.supportFaqItem.count({
      where: { question: { contains: marker } },
    });

    await expect(
      createSupportFaqAction({}, faqForm(`${marker} invasão?`, 'Não deve persistir.')),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(await prisma.supportFaqItem.count({ where: { question: { contains: marker } } })).toBe(
      rowsBefore,
    );
    expect(navigationMock.redirect).not.toHaveBeenCalled();
  });

  it('update: edita pergunta/resposta (sem tocar em ordem/ativo), audita e invalida', async () => {
    authMock.getCurrentUser.mockResolvedValue(adminSession());
    const created = await prisma.supportFaqItem.create({
      data: { question: `${marker} original?`, answer: 'Original.', sortOrder: 10 },
    });

    const state = await updateSupportFaqAction(
      {},
      faqForm(`${marker} editada?`, 'Editada.', created.id),
    );
    expect(state).toEqual({ ok: true, message: 'FAQ atualizada.' });

    const row = await prisma.supportFaqItem.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.question).toBe(`${marker} editada?`);
    expect(row.answer).toBe('Editada.');
    expect(row.sortOrder).toBe(10);
    expect(row.active).toBe(true);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'admin.support_faq_updated', userId: adminUserId },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.metadata).toEqual({ supportFaqId: created.id });
    expect(cacheMock.updateTag).toHaveBeenCalledWith('support-faq');
  });

  it('update com id não-uuid → mensagem de item inválido', async () => {
    authMock.getCurrentUser.mockResolvedValue(adminSession());
    const state = await updateSupportFaqAction(
      {},
      faqForm('Pergunta válida?', 'Resposta válida.', 'nao-e-uuid'),
    );
    expect(state).toEqual({ message: 'Identificador inválido' });
  });

  it('toggle desativa → some da listagem do chat (só ativas, na ordem)', async () => {
    authMock.getCurrentUser.mockResolvedValue(adminSession());
    const [first, second, third] = await Promise.all([
      prisma.supportFaqItem.create({
        data: { question: `${marker} ordem-1?`, answer: 'Um.', sortOrder: 1 },
      }),
      prisma.supportFaqItem.create({
        data: { question: `${marker} ordem-2?`, answer: 'Dois.', sortOrder: 2 },
      }),
      prisma.supportFaqItem.create({
        data: { question: `${marker} ordem-3?`, answer: 'Três.', sortOrder: 3 },
      }),
    ]);

    const form = new FormData();
    form.set('id', second.id);
    form.set('active', 'false');
    const state = await toggleSupportFaqActiveAction({}, form);
    expect(state.ok).toBe(true);

    // Fonte do chat: o item desativado sai; a ordem respeita sortOrder.
    // (Filtro por "ordem-": outros testes deste arquivo criam itens com o
    // mesmo marker — a asserção vale para o trio deste teste.)
    const active = await listSupportFaqItems();
    const mine = active
      .map((item) => item.question)
      .filter((q) => q.startsWith(`${marker} ordem-`));
    expect(mine).toEqual([`${marker} ordem-1?`, `${marker} ordem-3?`]);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'admin.support_faq_active_changed', userId: adminUserId },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.metadata).toEqual({ supportFaqId: second.id, active: false });
    void first;
    void third;
  });

  it('delete: apaga de vez; repetir → não encontrado; OWNER é recusado e nada some', async () => {
    authMock.getCurrentUser.mockResolvedValue(adminSession());
    const created = await prisma.supportFaqItem.create({
      data: { question: `${marker} apagar?`, answer: 'Some.' },
    });
    const form = new FormData();
    form.set('id', created.id);

    const state = await deleteSupportFaqAction({}, form);
    expect(state).toEqual({ ok: true, message: 'FAQ excluída.' });
    expect(await prisma.supportFaqItem.findUnique({ where: { id: created.id } })).toBeNull();

    const again = await deleteSupportFaqAction({}, form);
    expect(again).toEqual({ message: 'Item não encontrado.' });

    // Gate revalidado também no delete: OWNER não apaga nada.
    authMock.getCurrentUser.mockResolvedValue(ownerSession());
    const remaining = await prisma.supportFaqItem.create({
      data: { question: `${marker} apagar-2?`, answer: 'Fica.' },
    });
    const form2 = new FormData();
    form2.set('id', remaining.id);
    await expect(deleteSupportFaqAction({}, form2)).rejects.toThrow('NEXT_NOT_FOUND');
    expect(await prisma.supportFaqItem.findUnique({ where: { id: remaining.id } })).not.toBeNull();
  });
});
