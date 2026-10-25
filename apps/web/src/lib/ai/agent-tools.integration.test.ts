/**
 * Tools do agente por tenant (Fase 6): banco REAL (Postgres do compose),
 * sem rede e sem fetch — as tools só consultam o Prisma. Cobre: conteúdo
 * das tools de leitura, isolamento entre tenants (A nunca vê dado de B),
 * gate hasAgentKnowledge, resolução de comandos do tenant e auditoria com
 * metadata mínima (só {tool} — nunca argumentos/resultados, spec §31).
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres).
 * (Agendamento via tools: ver booking-tools.integration.test.ts.)
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '@smartatende/database';
import { resolveTenantCommand } from '@/lib/ai/agent-commands';
import { buildAgentToolSet, executeAgentTool, hasAgentKnowledge } from '@/lib/ai/agent-tools';
import { DEFAULT_NOT_FOUND_TEXT } from '@/lib/ai/commands';
import { upsertCompanyIdentity } from '@/lib/company-config-core';
import { saveAgendaSettings } from '@/lib/agenda/scheduling-core';

const runId = randomUUID().slice(0, 8);
const tenantIds: string[] = [];

async function seedTenant(suffix: string) {
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `tools-${suffix}-${runId}`, name: `Tools Tenant ${suffix}`, planId: starter.id },
  });
  tenantIds.push(tenant.id);
  return tenant;
}

beforeAll(async () => {
  // Tenant A: dados completos e próprios.
  const a = await seedTenant('a');
  await prisma.$transaction([
    prisma.tenant.update({ where: { id: a.id }, data: { workingHours: 'Seg a Sex, 9h às 18h' } }),
    prisma.service.createMany({
      data: [
        {
          tenantId: a.id,
          name: 'Corte de cabelo',
          priceCents: 5000,
          durationMinutes: 40,
          sortOrder: 1,
        },
        { tenantId: a.id, name: 'Manicure', priceCents: 3500, durationMinutes: 30, sortOrder: 2 },
        { tenantId: a.id, name: 'Serviço sob consulta', priceCents: null, sortOrder: 3 },
        { tenantId: a.id, name: 'Serviço inativo', priceCents: 9999, active: false },
      ],
    }),
    prisma.faqItem.createMany({
      data: [
        { tenantId: a.id, question: 'Como pago?', answer: 'Pix ou cartão.', sortOrder: 1 },
        {
          tenantId: a.id,
          question: 'Como remarcar?',
          answer: 'Pelo WhatsApp mesmo.',
          sortOrder: 2,
        },
      ],
    }),
    prisma.agentKnowledgeItem.createMany({
      data: [
        {
          tenantId: a.id,
          kind: 'POLICY',
          title: 'Política de troca',
          content: 'Troca em até 7 dias.',
          sortOrder: 1,
        },
        {
          tenantId: a.id,
          kind: 'RULE',
          title: 'Atraso',
          content: 'Tolerância de 10 minutos.',
          sortOrder: 2,
        },
        {
          tenantId: a.id,
          kind: 'INFO',
          title: 'Endereço',
          content: 'Rua das Flores, 123.',
          sortOrder: 3,
        },
        {
          tenantId: a.id,
          kind: 'INFO',
          title: 'Diferencial',
          content: 'Atendimento em domicílio.',
          sortOrder: 4,
        },
      ],
    }),
    prisma.agentCommand.create({
      data: {
        tenantId: a.id,
        name: 'endereco',
        description: 'Ver endereço',
        response: 'Rua das Flores, 123.',
      },
    }),
  ]);

  // Tenant B: um dado só, para provar que nada vaza para A.
  const b = await seedTenant('b');
  await prisma.$transaction([
    prisma.tenant.update({ where: { id: b.id }, data: { workingHours: 'Só terça, 14h às 16h' } }),
    prisma.service.create({
      data: { tenantId: b.id, name: 'Serviço secreto do B', priceCents: 1 },
    }),
  ]);
});

afterAll(async () => {
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } }); // cascade limpa tudo
  await prisma.$disconnect();
});

describe('executeAgentTool (banco real, isolamento por tenant)', () => {
  let tenantA = '';
  let tenantB = '';

  beforeAll(async () => {
    tenantA = (await prisma.tenant.findUniqueOrThrow({ where: { slug: `tools-a-${runId}` } })).id;
    tenantB = (await prisma.tenant.findUniqueOrThrow({ where: { slug: `tools-b-${runId}` } })).id;
  });

  it('get_services: serviços ativos com preço formatado em R$ e duração', async () => {
    const json = JSON.parse(await executeAgentTool(tenantA, 'get_services', {})) as {
      total: number;
      servicos: Array<{
        nome: string;
        preco: string;
        duracao_min?: number;
        descricao: string | null;
      }>;
    };
    expect(json.total).toBe(3); // inativo fica fora
    expect(json.servicos.map((s) => s.nome)).toEqual([
      'Corte de cabelo',
      'Manicure',
      'Serviço sob consulta',
    ]);
    const corte = json.servicos[0];
    expect(corte?.preco).toBe('R$ 50,00');
    expect(corte?.duracao_min).toBe(40);
    expect(json.servicos[2]?.preco).toBe('sob consulta');
  });

  it('get_faq: filtra por query; sem query retorna todas', async () => {
    const all = JSON.parse(await executeAgentTool(tenantA, 'get_faq', {})) as {
      total: number;
    };
    expect(all.total).toBe(2);

    const filtered = JSON.parse(await executeAgentTool(tenantA, 'get_faq', { query: 'pago' })) as {
      total: number;
      perguntas: Array<{ pergunta: string }>;
    };
    expect(filtered.total).toBe(1);
    expect(filtered.perguntas[0]?.pergunta).toBe('Como pago?');
  });

  it('get_working_hours: configurado → horário; não configurado → null com mensagem', async () => {
    const a = JSON.parse(await executeAgentTool(tenantA, 'get_working_hours', {})) as {
      horario: string | null;
    };
    expect(a.horario).toBe('Seg a Sex, 9h às 18h');

    const c = await seedTenant('empty-hours');
    const empty = JSON.parse(await executeAgentTool(c.id, 'get_working_hours', {})) as {
      horario: string | null;
      mensagem: string;
    };
    expect(empty.horario).toBeNull();
    expect(empty.mensagem).toContain('não configurado');
  });

  it('get_business_info: regras, informações e horário do tenant', async () => {
    const json = JSON.parse(await executeAgentTool(tenantA, 'get_business_info', {})) as {
      regras: Array<{ titulo: string; conteudo: string }>;
      informacoes: Array<{ titulo: string }>;
      horario: string | null;
    };
    expect(json.regras.map((r) => r.titulo)).toEqual(['Política de troca', 'Atraso']);
    expect(json.regras[0]?.conteudo).toBe('Troca em até 7 dias.');
    // Sincronização (out/2026): os títulos legados 'Sobre a empresa' e
    // 'Endereço' NÃO vêm mais como informacoes — a fonte canônica é o
    // CompanyConfig (campo `empresa`). Outros INFO continuam passando.
    expect(json.informacoes.map((i) => i.titulo)).toEqual(['Diferencial']);
    expect(json.horario).toBe('Seg a Sex, 9h às 18h');
  });

  it('isolamento: tool do tenant A nunca retorna dado do tenant B', async () => {
    const services = JSON.stringify(await executeAgentTool(tenantA, 'get_services', {}));
    expect(services).not.toContain('Serviço secreto do B');

    const infoB = JSON.stringify(await executeAgentTool(tenantB, 'get_business_info', {}));
    expect(infoB).not.toContain('Política de troca');

    const hoursB = JSON.parse(await executeAgentTool(tenantB, 'get_working_hours', {})) as {
      horario: string | null;
    };
    expect(hoursB.horario).toBe('Só terça, 14h às 16h');
  });

  it('tool desconhecida → {erro} genérico (sem stack/SQL)', async () => {
    const json = JSON.parse(await executeAgentTool(tenantA, 'drop_table', {})) as { erro: string };
    expect(json.erro).toBe('ferramenta desconhecida');
  });

  it('auditoria: ai.tool.executed com metadata SÓ {tool} (sem args/resultados)', async () => {
    const before = await prisma.auditLog.count({
      where: { tenantId: tenantA, action: 'ai.tool.executed' },
    });
    await executeAgentTool(tenantA, 'get_faq', { query: 'PIX e CPF 123' });

    const rows = await prisma.auditLog.findMany({
      where: { tenantId: tenantA, action: 'ai.tool.executed' },
      orderBy: { createdAt: 'asc' },
      skip: before,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.metadata).toEqual({ tool: 'get_faq' });

    // A query com suposto PII NÃO aparece em lugar nenhum do audit.
    const serialized = JSON.stringify(rows[0]?.metadata);
    expect(serialized).not.toContain('PIX');
    expect(serialized).not.toContain('123');
  });

  it('tool desconhecida não gera auditoria', async () => {
    const before = await prisma.auditLog.count({
      where: { tenantId: tenantA, action: 'ai.tool.executed' },
    });
    await executeAgentTool(tenantA, 'drop_table', {});
    expect(
      await prisma.auditLog.count({ where: { tenantId: tenantA, action: 'ai.tool.executed' } }),
    ).toBe(before);
  });
});

describe('hasAgentKnowledge (gate de ativação das tools)', () => {
  it('tenant com dados → true; tenant vazio → false', async () => {
    const a = (await prisma.tenant.findUniqueOrThrow({ where: { slug: `tools-a-${runId}` } })).id;
    expect(await hasAgentKnowledge(a)).toBe(true);

    const empty = await seedTenant('empty-knowledge');
    expect(await hasAgentKnowledge(empty.id)).toBe(false);
  });
});

describe('resolveTenantCommand (banco real)', () => {
  it('comando do tenant resolve; desconhecido → not-found; conversa → not-command', async () => {
    const a = (await prisma.tenant.findUniqueOrThrow({ where: { slug: `tools-a-${runId}` } })).id;

    const known = await resolveTenantCommand(a, '/endereco');
    expect(known).toEqual({ type: 'reply', body: 'Rua das Flores, 123.' });

    const unknown = await resolveTenantCommand(a, '/nao-existe');
    expect(unknown).toEqual({ type: 'not-found', body: DEFAULT_NOT_FOUND_TEXT });

    expect(await resolveTenantCommand(a, 'quanto custa o corte?')).toEqual({
      type: 'not-command',
    });
  });

  it('comando do tenant A não existe no tenant B (isolamento)', async () => {
    const b = (await prisma.tenant.findUniqueOrThrow({ where: { slug: `tools-b-${runId}` } })).id;
    const result = await resolveTenantCommand(b, '/endereco');
    expect(result.type).toBe('not-found');
  });
});

describe('buildAgentToolSet', () => {
  it('prende o tenantId no executor (closure) — execução usa o tenant certo', async () => {
    const b = (await prisma.tenant.findUniqueOrThrow({ where: { slug: `tools-b-${runId}` } })).id;
    const set = buildAgentToolSet(b);
    // 11 tools (clássicas + evolução da agenda) + 3 da evolução de
    // avaliações (profissionais elegíveis, pedir avaliação, comentário).
    expect(set.definitions.map((d) => d.function.name)).toHaveLength(14);

    const json = JSON.parse(await set.execute('get_services', {})) as {
      servicos: Array<{ nome: string }>;
    };
    expect(json.servicos).toEqual([
      { nome: 'Serviço secreto do B', preco: 'R$ 0,01', descricao: null, tipo: 'serviço' },
    ]);
  });
});

describe('gates de cancelamento/remarcação pela IA (configurações da agenda)', () => {
  it('aiCanCancel=false: a tool recusa cancelar — a regra da empresa nunca é burlada', async () => {
    const tenant = await seedTenant('gate-cancel');
    await saveAgendaSettings(tenant.id, { aiCanCancel: false });

    const result = JSON.parse(
      await executeAgentTool(tenant.id, 'cancel_appointment', {
        date: '2026-01-13',
        time: '09:00',
      }),
    ) as { sucesso: boolean; erro: string };
    expect(result.sucesso).toBe(false);
    expect(result.erro).toContain('não permite cancelamento');
  });

  it('aiCanReschedule=false: a tool recusa remarcar (antes de tocar no agendamento)', async () => {
    const tenant = await seedTenant('gate-resched');
    await saveAgendaSettings(tenant.id, { aiCanReschedule: false });

    const result = JSON.parse(
      await executeAgentTool(tenant.id, 'reschedule_appointment', {
        date: '2026-01-13',
        time: '09:00',
        new_date: '2026-01-13',
        new_time: '10:00',
      }),
    ) as { sucesso: boolean; erro: string };
    expect(result.sucesso).toBe(false);
    expect(result.erro).toContain('não permite remarcação');
  });

  it('com a permissão ligada (default), o fluxo segue: sem agendamento do cliente, o erro é de busca, não de gate', async () => {
    const tenant = await seedTenant('gate-open');

    const result = JSON.parse(
      await executeAgentTool(tenant.id, 'cancel_appointment', {
        date: '2026-01-13',
        time: '09:00',
      }),
    ) as { sucesso: boolean; erro: string };
    expect(result.sucesso).toBe(false);
    expect(result.erro).toContain('não há agendamento');
  });
});

describe('get_business_info com o perfil da empresa (configuração obrigatória)', () => {
  it('empresa configurada → identidade persistida chega na tool; sem config → null', async () => {
    // Ids dos tenants do seed (mesmo padrão do beforeAll deste arquivo).
    const tenantAId = (
      await prisma.tenant.findUniqueOrThrow({ where: { slug: `tools-a-${runId}` } })
    ).id;
    const tenantBId = (
      await prisma.tenant.findUniqueOrThrow({ where: { slug: `tools-b-${runId}` } })
    ).id;

    // Tenant A ainda NÃO tem CompanyConfig → campo empresa = null.
    const before = JSON.parse(await executeAgentTool(tenantAId, 'get_business_info', {})) as {
      empresa: unknown;
    };
    expect(before.empresa).toBeNull();

    const actor = await prisma.user.create({
      data: { email: `tools-config-${runId}@example.com`, name: 'Gerente Tools' },
    });
    try {
      await upsertCompanyIdentity(tenantAId, actor.id, {
        segment: 'Beleza',
        description: 'Salão completo.',
        website: 'https://salao.example.com',
        email: null,
        phone: '(11) 98888-7777',
        address: 'Av. Paulista, 1000',
        city: 'São Paulo',
        state: 'SP',
        country: 'Brasil',
      });

      const after = JSON.parse(await executeAgentTool(tenantAId, 'get_business_info', {})) as {
        empresa: {
          segmento: string | null;
          descricao: string | null;
          site: string | null;
          email: string | null;
          telefone: string | null;
          endereco: string | null;
          cidade: string | null;
          estado: string | null;
          pais: string | null;
        } | null;
      };
      expect(after.empresa).toEqual({
        segmento: 'Beleza',
        descricao: 'Salão completo.',
        site: 'https://salao.example.com',
        email: null,
        telefone: '(11) 98888-7777',
        endereco: 'Av. Paulista, 1000',
        cidade: 'São Paulo',
        estado: 'SP',
        pais: 'Brasil',
      });
    } finally {
      await prisma.user.deleteMany({ where: { id: actor.id } });
    }

    // Isolamento: o tenant B não vê o perfil do A.
    const b = JSON.parse(await executeAgentTool(tenantBId, 'get_business_info', {})) as {
      empresa: unknown;
    };
    expect(b.empresa).toBeNull();
  });
});
