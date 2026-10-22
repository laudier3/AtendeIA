/**
 * Sistema de feedback: banco REAL, sem rede. Cobre o núcleo de dados —
 * envio (autor/tenant/valores default), listagem administrativa (busca,
 * filtros de categoria/status/período, paginação) e triagem com histórico
 * no AuditLog (status/prioridade reversíveis). A listagem é do admin do
 * SaaS: enxerga TODOS os tenants por design (a página vive atrás de
 * requireSuperAdmin); o isolamento por tenant nasce na sessão — o POST
 * deriva o tenant do usuário logado, nunca do corpo da requisição.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `server-only` só existe no runtime do Next — neutro em teste (padrão
// dos demais integration tests, ex.: support-faq-actions).
vi.mock('server-only', () => ({}));

import { prisma } from '@smartatende/database';

import {
  FEEDBACK_PRIORITY_CHANGE_ACTION,
  FEEDBACK_STATUS_CHANGE_ACTION,
  adminUpdateFeedback,
  createFeedback,
  getAdminFeedbackDetail,
  listAdminFeedback,
  listFeedbackAuditEvents,
} from '@/lib/feedback/feedback-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];
const userIds: string[] = [];

let tenantAId = '';
let tenantBId = '';
let authorAId = '';
let adminUserId = '';

// Todos os títulos carregam o runId — `q=runId` escopa as consultas de
// listagem EXATAMENTE para as linhas desta execução (o banco acumula
// feedbacks de e2e/execuções anteriores).
let bugId = '';
let suggestionId = '';
let complaintId = '';
let rejectedId = '';
let oldPraiseId = '';
let tenantBFeedbackId = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const tenantA = await prisma.tenant.create({
    data: { slug: `fb-a-${runId}`, name: 'Feedback A', planId: starter.id },
  });
  tenantAId = tenantA.id;
  tenantIds.push(tenantA.id);
  const tenantB = await prisma.tenant.create({
    data: { slug: `fb-b-${runId}`, name: 'Feedback B', planId: starter.id },
  });
  tenantBId = tenantB.id;
  tenantIds.push(tenantB.id);

  const authorA = await prisma.user.create({
    data: { email: `fb-autor-a-${runId}@exemplo.com`, name: 'Autora A' },
  });
  authorAId = authorA.id;
  userIds.push(authorA.id);
  const authorB = await prisma.user.create({
    data: { email: `fb-autor-b-${runId}@exemplo.com`, name: 'Autor B' },
  });
  userIds.push(authorB.id);
  const admin = await prisma.user.create({
    data: { email: `fb-admin-${runId}@exemplo.com`, name: 'Admin do SaaS' },
  });
  adminUserId = admin.id;
  userIds.push(admin.id);

  await prisma.userTenant.createMany({
    data: [
      { userId: authorA.id, tenantId: tenantA.id, role: 'OWNER' },
      { userId: authorB.id, tenantId: tenantB.id, role: 'OWNER' },
      { userId: admin.id, tenantId: tenantA.id, role: 'ADMIN' },
    ],
  });

  // Fixtures via createFeedback (o código sob teste) — campos variados
  // para filtros; o padrão MEDIUM/RECEIVED sai do default do schema.
  bugId = (
    await createFeedback({
      userId: authorAId,
      tenantId: tenantAId,
      category: 'BUG',
      title: `Erro ao salvar ${runId}`,
      description: 'Botão não responde na primeira tentativa.',
      priority: 'HIGH',
      satisfaction: 2,
      sourcePage: '/painel/configuracoes',
    })
  ).id;
  suggestionId = (
    await createFeedback({
      userId: authorAId,
      tenantId: tenantAId,
      category: 'SUGGESTION',
      title: `Ajuste na agenda ${runId}`,
      description: 'Um atalho para a agenda na home ajudaria.',
      satisfaction: 5,
    })
  ).id;
  complaintId = (
    await createFeedback({
      userId: authorAId,
      tenantId: tenantAId,
      category: 'COMPLAINT',
      title: `Suporte demorado ${runId}`,
      description: 'Esperei dois dias por uma resposta no chat.',
      priority: 'LOW',
      satisfaction: 1,
    })
  ).id;
  tenantBFeedbackId = (
    await createFeedback({
      userId: authorB.id,
      tenantId: tenantBId,
      category: 'PRAISE',
      title: `Adorei o novo painel ${runId}`,
      description: 'Ficou muito mais rápido e claro de navegar.',
    })
  ).id;

  // Fixtures diretas (estado que o envio não produz): status REJECTED
  // (triagem anterior) e um feedback de 60 dias atrás (filtro de período).
  const rejected = await prisma.feedback.create({
    data: {
      userId: authorAId,
      tenantId: tenantAId,
      category: 'COMPLAINT',
      title: `Cobrança duplicada ${runId}`,
      description: 'Recebi duas cobranças no mesmo mês.',
      priority: 'HIGH',
      status: 'REJECTED',
    },
  });
  rejectedId = rejected.id;
  const oldPraise = await prisma.feedback.create({
    data: {
      userId: authorAId,
      tenantId: tenantAId,
      category: 'PRAISE',
      title: `Equipe nota dez ${runId}`,
      description: 'Feedback antigo usado no filtro de período.',
      priority: 'MEDIUM',
      status: 'RECEIVED',
      createdAt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
    },
  });
  oldPraiseId = oldPraise.id;
});

afterAll(async () => {
  // Audit primeiro: as linhas referenciam o admin (FK SetNull não apaga).
  await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
  // FKs de Feedback são SetNull — apagar feedback antes de user/tenant.
  await prisma.feedback.deleteMany({
    where: { tenantId: { in: tenantIds } },
  });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

describe('createFeedback: envio do painel', () => {
  it('grava autor/tenant e aplica os defaults (MEDIUM, RECEIVED, nota null)', async () => {
    const created = await createFeedback({
      userId: authorAId,
      tenantId: tenantAId,
      category: 'SUGGESTION',
      title: `Defaults ${runId}`,
      description: 'Descrição com mais de dez caracteres.',
      sourcePage: '/painel/conversas',
    });

    const row = await prisma.feedback.findUniqueOrThrow({ where: { id: created.id } });
    expect(row).toMatchObject({
      userId: authorAId,
      tenantId: tenantAId,
      category: 'SUGGESTION',
      priority: 'MEDIUM',
      satisfaction: null,
      status: 'RECEIVED',
      sourcePage: '/painel/conversas',
    });

    await prisma.feedback.delete({ where: { id: created.id } });
  });
});

describe('listAdminFeedback: busca, filtros e paginação', () => {
  it('busca por título, descrição, nome e e-mail do autor', async () => {
    const byTitle = await listAdminFeedback({ page: 1, pageSize: 15, q: `salvar ${runId}` });
    expect(byTitle.rows.map((row) => row.id)).toContain(bugId);

    const byDescription = await listAdminFeedback({ page: 1, pageSize: 15, q: 'não responde' });
    expect(byDescription.rows.map((row) => row.id)).toContain(bugId);

    const byEmail = await listAdminFeedback({
      page: 1,
      pageSize: 15,
      q: `fb-autor-a-${runId}@exemplo.com`,
    });
    expect(byEmail.rows.map((row) => row.id)).toContain(bugId);

    const byName = await listAdminFeedback({ page: 1, pageSize: 15, q: 'Autora A' });
    expect(byName.rows.map((row) => row.id)).toContain(bugId);
  });

  it('filtra por categoria (combinável com a busca)', async () => {
    const bugs = await listAdminFeedback({ page: 1, pageSize: 15, q: runId, category: 'BUG' });
    expect(bugs.rows.map((row) => row.id)).toEqual([bugId]);
    expect(bugs.total).toBe(1);

    const suggestions = await listAdminFeedback({
      page: 1,
      pageSize: 15,
      q: runId,
      category: 'SUGGESTION',
    });
    const suggestionRows = suggestions.rows.map((row) => row.id);
    expect(suggestionRows).toContain(suggestionId);
    expect(suggestionRows).not.toContain(complaintId);
  });

  it('filtra por status (triagem anterior aparece sem mexer nas demais)', async () => {
    const rejected = await listAdminFeedback({
      page: 1,
      pageSize: 15,
      q: runId,
      status: 'REJECTED',
    });
    expect(rejected.rows.map((row) => row.id)).toEqual([rejectedId]);
  });

  it('filtra por período: 7 dias exclui o antigo, 90 dias inclui', async () => {
    const last7 = await listAdminFeedback({ page: 1, pageSize: 15, q: runId, period: '7d' });
    expect(last7.rows.map((row) => row.id)).not.toContain(oldPraiseId);

    const last90 = await listAdminFeedback({ page: 1, pageSize: 15, q: runId, period: '90d' });
    expect(last90.rows.map((row) => row.id)).toContain(oldPraiseId);
  });

  it('pagina sem repetir nem pular linhas (snapshot da mesma consulta)', async () => {
    const all = await listAdminFeedback({ page: 1, pageSize: 100, q: runId });
    const total = all.total;
    // 6 fixtures desta execução (o teste de defaults cria e apaga a 7ª).
    expect(total).toBeGreaterThanOrEqual(6);

    const pageSize = 2;
    const page1 = await listAdminFeedback({ page: 1, pageSize, q: runId });
    const pageLast = await listAdminFeedback({
      page: Math.ceil(total / pageSize),
      pageSize,
      q: runId,
    });

    expect(page1.total).toBe(total);
    expect(page1.rows).toHaveLength(pageSize);
    expect(pageLast.rows).toHaveLength(total - (Math.ceil(total / pageSize) - 1) * pageSize);

    // Primeira + última página: sem repetição e tudo dentro do snapshot.
    const combined = [...page1.rows, ...pageLast.rows].map((row) => row.id);
    expect(new Set(combined).size).toBe(combined.length);
    const allIds = new Set(all.rows.map((row) => row.id));
    for (const id of combined) expect(allIds.has(id)).toBe(true);
  });

  it('visão do admin do SaaS atravessa tenants e o detalhe aponta a empresa certa', async () => {
    const all = await listAdminFeedback({ page: 1, pageSize: 100, q: runId });
    const tenants = new Set(all.rows.map((row) => row.tenant?.name));
    expect(tenants).toEqual(new Set(['Feedback A', 'Feedback B']));

    const detailB = await getAdminFeedbackDetail(tenantBFeedbackId);
    expect(detailB?.tenant?.name).toBe('Feedback B');
    expect(detailB?.user?.name).toBe('Autor B');
  });
});

describe('adminUpdateFeedback: triagem auditada', () => {
  it('transiciona status + prioridade, marca o ator e grava o AuditLog', async () => {
    expect(
      await adminUpdateFeedback({
        feedbackId: bugId,
        status: 'IN_ANALYSIS',
        priority: 'HIGH',
        adminUserId,
      }),
    ).toBe('ok');

    const detail = await getAdminFeedbackDetail(bugId);
    expect(detail?.status).toBe('IN_ANALYSIS');
    expect(detail?.lastStatusChangedAt).not.toBeNull();
    expect(detail?.lastStatusChangedBy?.name).toBe('Admin do SaaS');

    const events = await listFeedbackAuditEvents(bugId);
    const statusEvent = events.find((event) => event.action === FEEDBACK_STATUS_CHANGE_ACTION);
    expect(statusEvent).toMatchObject({
      previous: 'RECEIVED',
      next: 'IN_ANALYSIS',
      admin: { name: 'Admin do SaaS' },
    });
    const priorityEvent = events.find((event) => event.action === FEEDBACK_PRIORITY_CHANGE_ACTION);
    // priority já era HIGH — nenhuma mudança de prioridade foi gravada.
    expect(priorityEvent).toBeUndefined();
  });

  it('prioridade sozinha também entra no histórico', async () => {
    const result = await adminUpdateFeedback({
      feedbackId: bugId,
      priority: 'MEDIUM',
      adminUserId,
    });
    expect(result).toBe('ok');

    const events = await listFeedbackAuditEvents(bugId);
    expect(
      events.some(
        (event) =>
          event.action === FEEDBACK_PRIORITY_CHANGE_ACTION &&
          event.previous === 'HIGH' &&
          event.next === 'MEDIUM',
      ),
    ).toBe(true);
  });

  it('é reversível: voltar ao RECEIVED grava a transição nova', async () => {
    await adminUpdateFeedback({ feedbackId: bugId, status: 'RECEIVED', adminUserId });

    const events = await listFeedbackAuditEvents(bugId);
    expect(
      events.some(
        (event) =>
          event.action === FEEDBACK_STATUS_CHANGE_ACTION &&
          event.previous === 'IN_ANALYSIS' &&
          event.next === 'RECEIVED',
      ),
    ).toBe(true);
    expect((await getAdminFeedbackDetail(bugId))?.status).toBe('RECEIVED');
  });

  it('sem mudança real, nada é gravado no AuditLog', async () => {
    const before = await listFeedbackAuditEvents(bugId);
    expect(await adminUpdateFeedback({ feedbackId: bugId, status: 'RECEIVED', adminUserId })).toBe(
      'ok',
    );
    const after = await listFeedbackAuditEvents(bugId);
    expect(after).toHaveLength(before.length);
  });

  it('feedback inexistente devolve not_found (sem exceção)', async () => {
    expect(
      await adminUpdateFeedback({ feedbackId: randomUUID(), status: 'REJECTED', adminUserId }),
    ).toBe('not_found');
  });
});
