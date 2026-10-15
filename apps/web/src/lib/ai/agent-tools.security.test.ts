/**
 * Isolamento entre tenants na camada de conhecimento do agente (Fase 6):
 * banco REAL (Postgres do compose), sem rede. O modelo de ameaça: o LLM é
 * um adversário (spec §33/§34) — tools e comandos SÓ podem enxergar dados
 * do tenant da conexão, independente de argumentos forjados, e a auditoria
 * nunca registra argumentos/resultados (podem conter PII do cliente).
 *
 * Projeto `security` do Vitest (globalSetup exige Postgres).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { resolveTenantCommand } from '@/lib/ai/agent-commands';
import { executeAgentTool } from '@/lib/ai/agent-tools';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

let tenantA = '';
let tenantB = '';

beforeAll(async () => {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });

  const a = await prisma.tenant.create({
    data: { slug: `sec-a-${runId}`, name: 'Security A', planId: starter.id },
  });
  tenantA = a.id;
  tenantIds.push(a.id);

  const b = await prisma.tenant.create({
    data: { slug: `sec-b-${runId}`, name: 'Security B', planId: starter.id },
  });
  tenantB = b.id;
  tenantIds.push(b.id);

  await prisma.$transaction([
    prisma.tenant.update({
      where: { id: tenantA },
      data: { workingHours: 'Horário SECRETO do A' },
    }),
    prisma.service.create({
      data: { tenantId: tenantA, name: 'Serviço confidencial do A', priceCents: 100 },
    }),
    prisma.faqItem.create({
      data: { tenantId: tenantA, question: 'Segredo do A?', answer: 'Resposta confidencial do A' },
    }),
    prisma.agentKnowledgeItem.create({
      data: {
        tenantId: tenantA,
        kind: 'POLICY',
        title: 'Política do A',
        content: 'Conteúdo confidencial do A',
      },
    }),
    prisma.agentCommand.create({
      data: {
        tenantId: tenantA,
        name: 'vip',
        description: 'Só do A',
        response: 'Resposta VIP do A',
      },
    }),
    prisma.professional.create({
      data: { tenantId: tenantA, name: 'Dr. Confidencial A', role: 'Segredo do A' },
    }),

    prisma.tenant.update({
      where: { id: tenantB },
      data: { workingHours: 'Horário SECRETO do B' },
    }),
    prisma.service.create({
      data: { tenantId: tenantB, name: 'Serviço confidencial do B', priceCents: 200 },
    }),
    prisma.agentCommand.create({
      data: {
        tenantId: tenantB,
        name: 'vip',
        description: 'Só do B',
        response: 'Resposta VIP do B',
      },
    }),
    prisma.professional.create({
      data: { tenantId: tenantB, name: 'Dr. Confidencial B', role: 'Segredo do B' },
    }),
  ]);
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
  await prisma.$disconnect();
});

describe('tools: isolamento estrutural entre tenants', () => {
  it('get_services do A nunca vaza dado do B — nem com args forjados', async () => {
    // O modelo pode inventar qualquer argumento; o executor ignora args
    // de get_services e filtra SÓ por tenantId.
    const json = await executeAgentTool(tenantA, 'get_services', { tenantId: tenantB, tudo: 'x' });
    expect(json).toContain('Serviço confidencial do A');
    expect(json).not.toContain('Serviço confidencial do B');

    const jsonB = await executeAgentTool(tenantB, 'get_services', { tenantId: tenantA });
    expect(jsonB).toContain('Serviço confidencial do B');
    expect(jsonB).not.toContain('Serviço confidencial do A');
  });

  it('list_professionals e slots do A nunca vazam profissionais do B — nem com nome forjado', async () => {
    // O modelo pode pedir um profissional do B por NOME — a resolução é
    // sempre escopada ao tenant da conexão.
    const json = await executeAgentTool(tenantA, 'list_professionals', {});
    expect(json).toContain('Dr. Confidencial A');
    expect(json).not.toContain('Dr. Confidencial B');

    const slots = await executeAgentTool(tenantA, 'get_available_slots', {
      date: '2030-01-07',
      professional: 'Dr. Confidencial B',
    });
    // O nome forjado aparece só no eco do erro — dado REAL do B (o cargo)
    // nunca pode vazar na resposta.
    expect(slots).toContain('não encontrado');
    expect(slots).not.toContain('Segredo do B');

    const jsonB = await executeAgentTool(tenantB, 'list_professionals', {});
    expect(jsonB).toContain('Dr. Confidencial B');
    expect(jsonB).not.toContain('Dr. Confidencial A');
  });

  it('get_working_hours e get_business_info respeitam o tenant, nunca o args', async () => {
    const hours = await executeAgentTool(tenantA, 'get_working_hours', {
      tenantId: tenantB,
    });
    expect(hours).toContain('Horário SECRETO do A');
    expect(hours).not.toContain('Horário SECRETO do B');

    const info = await executeAgentTool(tenantA, 'get_business_info', {});
    expect(info).toContain('Conteúdo confidencial do A');
    expect(info).not.toContain('Conteúdo confidencial do B');
  });

  it('get_faq: query forjada com dado do B não resgata linhas do B para o A', async () => {
    const json = await executeAgentTool(tenantA, 'get_faq', {
      query: 'Resposta confidencial do B',
    });
    expect(json).not.toContain('Resposta confidencial do B');
    const parsed = JSON.parse(json) as { total: number };
    expect(parsed.total).toBe(0);
  });
});

describe('comandos: isolamento estrutural entre tenants', () => {
  it('comando de MESMO nome resolve só a linha do próprio tenant', async () => {
    const a = await resolveTenantCommand(tenantA, '/vip');
    expect(a).toEqual({ type: 'reply', body: 'Resposta VIP do A' });

    const b = await resolveTenantCommand(tenantB, '/vip');
    expect(b).toEqual({ type: 'reply', body: 'Resposta VIP do B' });
  });

  it('built-ins continuam disponíveis para todos (sem vazamento de linhas)', async () => {
    const menu = await resolveTenantCommand(tenantA, '/menu');
    expect(menu.type).toBe('reply');
    if (menu.type !== 'reply') return;
    expect(menu.body).toContain('/vip — Só do A');
    expect(menu.body).not.toContain('Só do B');
  });
});

describe('auditoria: mínima e sem PII', () => {
  it('audit registra só {tool} no tenant correto — args/resultados nunca aparecem', async () => {
    // Escopo por tenant: arquivos rodando em paralelo (mesmo banco)
    // executam tools em OUTROS tenants — sem o filtro o skip contaria
    // linhas de testes vizinhos e flakaria.
    const before = await prisma.auditLog.count({
      where: { action: 'ai.tool.executed', tenantId: tenantA },
    });

    // A query simula um cliente vazando CPF/telefone para o modelo; o
    // resultado simula a resposta vazando o preço confidencial.
    await executeAgentTool(tenantA, 'get_faq', {
      query: 'CPF 123.456.789-00 telefone 5511999999999',
    });
    await executeAgentTool(tenantA, 'get_services', {});

    const audits = await prisma.auditLog.findMany({
      where: { action: 'ai.tool.executed', tenantId: tenantA },
      orderBy: { createdAt: 'asc' },
      skip: before,
    });
    expect(audits).toHaveLength(2);
    for (const audit of audits) {
      expect(audit.tenantId).toBe(tenantA);
      expect(Object.keys(audit.metadata as object).sort()).toEqual(['tool']);
    }

    const serialized = JSON.stringify(audits);
    expect(serialized).not.toContain('123.456.789-00');
    expect(serialized).not.toContain('5511999999999');
    expect(serialized).not.toContain('Serviço confidencial');
  });
});
