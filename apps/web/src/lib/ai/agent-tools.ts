// ─── Tools da IA por tenant (Fase 6 — spec §9 parcial) ───────────
// Dados de negócio (serviços, FAQ, horário, políticas) consultados em
// TEMPO REAL por function calling — nunca embutidos no prompt estático
// (spec §33: contexto mínimo, anti-alucinação). Worker-safe. Toda query
// filtra SÓ por tenantId: o modelo nunca influencia o escopo (isolamento
// estrutural). Auditoria por execução sem argumentos/resultados (PII).

import { prisma } from '@smartatende/database';

import type { ChatToolDefinition } from '@/lib/ai/provider';

const MAX_FAQ_RESULTS = 10;
const MAX_SERVICES_RESULTS = 50;
const MAX_RESPONSE_LENGTH = 500;

function formatPrice(cents: number | null): string {
  if (cents === null) return 'sob consulta';
  return `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;
}

function truncateResponse(value: string): string {
  return value.length > MAX_RESPONSE_LENGTH ? `${value.slice(0, MAX_RESPONSE_LENGTH - 1)}…` : value;
}

export const ALL_AGENT_TOOL_DEFINITIONS: ChatToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_services',
      description:
        'Lista os serviços da empresa com preços e duração. Use ANTES de citar qualquer serviço, preço ou procedimento.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_faq',
      description:
        'Busca perguntas frequentes da empresa. Use para dúvidas sobre pagamento, agendamento, políticas e processos.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Termo opcional para filtrar (ex.: pagamento)' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_working_hours',
      description:
        'Retorna o horário de atendimento da empresa. Use SEMPRE antes de informar horário de funcionamento.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_business_info',
      description:
        'Retorna regras, políticas e informações institucionais da empresa (troca, garantia, endereço). Use ANTES de citar qualquer política.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
];

/** Coerção defensiva dos argumentos vindos do modelo — nunca confiar no
 * LLM: valores inválidos viram defaults seguros. Pura (unit-testável). */
export function sanitizeToolArgs(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (name !== 'get_faq') return {};
  const query = typeof args['query'] === 'string' ? args['query'].trim().slice(0, 200) : '';
  return query ? { query } : {};
}

type ToolResult = {
  /** JSON entregue ao modelo — dados ou erro genérico (nunca SQL/stack). */
  json: string;
};

async function runGetServices(tenantId: string): Promise<ToolResult> {
  const services = await prisma.service.findMany({
    where: { tenantId, active: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    take: MAX_SERVICES_RESULTS,
    select: { name: true, description: true, priceCents: true, durationMinutes: true },
  });

  return {
    json: JSON.stringify({
      total: services.length,
      servicos: services.map((service) => ({
        nome: service.name,
        descricao: service.description ? truncateResponse(service.description) : null,
        preco: formatPrice(service.priceCents),
        ...(service.durationMinutes !== null ? { duracao_min: service.durationMinutes } : {}),
      })),
    }),
  };
}

async function runGetFaq(tenantId: string, query?: string): Promise<ToolResult> {
  const items = await prisma.faqItem.findMany({
    where: {
      tenantId,
      active: true,
      ...(query
        ? {
            OR: [
              { question: { contains: query, mode: 'insensitive' } },
              { answer: { contains: query, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    take: MAX_FAQ_RESULTS,
    select: { question: true, answer: true },
  });

  return {
    json: JSON.stringify({
      total: items.length,
      perguntas: items.map((item) => ({
        pergunta: item.question,
        resposta: truncateResponse(item.answer),
      })),
    }),
  };
}

async function runGetWorkingHours(tenantId: string): Promise<ToolResult> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { workingHours: true },
  });

  return {
    json: JSON.stringify({
      horario: tenant?.workingHours ?? null,
      ...(tenant?.workingHours
        ? {}
        : { mensagem: 'Horário de atendimento não configurado pela empresa.' }),
    }),
  };
}

async function runGetBusinessInfo(tenantId: string): Promise<ToolResult> {
  const [rules, info, tenant] = await Promise.all([
    prisma.agentKnowledgeItem.findMany({
      where: { tenantId, active: true, kind: { in: ['POLICY', 'RULE'] } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { title: true, content: true },
    }),
    prisma.agentKnowledgeItem.findMany({
      where: { tenantId, active: true, kind: 'INFO' },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { title: true, content: true },
    }),
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { workingHours: true } }),
  ]);

  return {
    json: JSON.stringify({
      regras: rules.map((item) => ({
        titulo: item.title,
        conteudo: truncateResponse(item.content),
      })),
      informacoes: info.map((item) => ({
        titulo: item.title,
        conteudo: truncateResponse(item.content),
      })),
      horario: tenant?.workingHours ?? null,
    }),
  };
}

/**
 * Executa UMA tool do agente com isolamento por tenant. Erros viram
 * {erro} genérico ao modelo (nunca SQL/stack); auditoria não quebra a
 * execução. Metadata do audit só {tool} — argumentos e resultados podem
 * conter PII (spec §31).
 */
export async function executeAgentTool(
  tenantId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const sanitized = sanitizeToolArgs(name, args);

  let json: string;
  try {
    switch (name) {
      case 'get_services':
        json = (await runGetServices(tenantId)).json;
        break;
      case 'get_faq':
        json = (
          await runGetFaq(
            tenantId,
            typeof sanitized['query'] === 'string' ? sanitized['query'] : undefined,
          )
        ).json;
        break;
      case 'get_working_hours':
        json = (await runGetWorkingHours(tenantId)).json;
        break;
      case 'get_business_info':
        json = (await runGetBusinessInfo(tenantId)).json;
        break;
      default:
        return JSON.stringify({ erro: 'ferramenta desconhecida' });
    }
  } catch (error) {
    console.error('[ai] falha ao executar tool do agente:', error);
    return JSON.stringify({ erro: 'falha ao consultar os dados da empresa' });
  }

  // Auditoria só de execuções bem-sucedidas de tools conhecidas; falha do
  // audit não quebra o turno. Metadata só {tool} — argumentos e resultados
  // podem conter PII (spec §31).
  try {
    await prisma.auditLog.create({
      data: { action: 'ai.tool.executed', tenantId, metadata: { tool: name } },
    });
  } catch (error) {
    console.warn('[ai] falha ao auditar execução de tool:', error);
  }

  return json;
}

/**
 * O agente do tenant tem dados de negócio configurados? Gate de ativação
 * das tools — tenants sem dados seguem com chamada SEM tools (payload
 * menor, comportamento e custo idênticos ao atual).
 */
export async function hasAgentKnowledge(tenantId: string): Promise<boolean> {
  const [tenant, services, faqs, knowledge] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { workingHours: true } }),
    prisma.service.count({ where: { tenantId, active: true } }),
    prisma.faqItem.count({ where: { tenantId, active: true } }),
    prisma.agentKnowledgeItem.count({ where: { tenantId, active: true } }),
  ]);
  return (tenant?.workingHours ?? null) !== null || services > 0 || faqs > 0 || knowledge > 0;
}

export type AgentToolSet = {
  definitions: ChatToolDefinition[];
  /** Executor com o tenantId já ligado (closure) — agent-core não vê banco. */
  execute: (name: string, args: Record<string, unknown>) => Promise<string>;
};

/** Conjunto de tools do agente do tenant, pronto para injetar no turno. */
export function buildAgentToolSet(tenantId: string): AgentToolSet {
  return {
    definitions: ALL_AGENT_TOOL_DEFINITIONS,
    execute: (name, args) => executeAgentTool(tenantId, name, args),
  };
}
