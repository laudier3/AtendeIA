// ─── Tools da IA por tenant (Fase 6 — spec §9 parcial) ───────────
// Dados de negócio (serviços, FAQ, horário, políticas) consultados em
// TEMPO REAL por function calling — nunca embutidos no prompt estático
// (spec §33: contexto mínimo, anti-alucinação). Worker-safe. Toda query
// filtra SÓ por tenantId: o modelo nunca influencia o escopo (isolamento
// estrutural). Auditoria por execução sem argumentos/resultados (PII).

import { prisma } from '@smartatende/database';

import {
  bookAppointment,
  cancelAppointment,
  formatBrazilDate,
  getAvailableSlots,
  getBrazilDateParts,
  getNextAvailableSlots,
  minutesToTimeLabel,
  timeLabelToMinutes,
  WEEKDAY_LABELS_PT,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';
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
  {
    type: 'function',
    function: {
      name: 'get_available_slots',
      description:
        'Consulta a agenda da empresa e retorna os horários disponíveis para agendamento (fuso de Brasília). Use SEMPRE antes de oferecer QUALQUER horário ao cliente. Nunca invente horários.',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description:
              'Data opcional no formato YYYY-MM-DD. Sem data, retorna os próximos dias com horários livres.',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_appointment',
      description:
        'Marca um horário na agenda da empresa. Chame SOMENTE depois de o cliente confirmar explicitamente a data e o horário. Se a reserva falhar, reofereça ao cliente um dos horarios_disponiveis retornados.',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: 'Data confirmada pelo cliente, no formato YYYY-MM-DD.',
          },
          time: {
            type: 'string',
            description: 'Horário confirmado pelo cliente, no formato HH:MM (ex.: 14:30).',
          },
          client_name: { type: 'string', description: 'Nome do cliente, se ele informou.' },
          service: { type: 'string', description: 'Serviço desejado, se o cliente informou.' },
        },
        required: ['date', 'time'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_upcoming_appointments',
      description:
        'Lista os próximos agendamentos do CLIENTE desta conversa (fuso de Brasília). Use ANTES de cancelar ou remarcar — o cliente pode ter mais de um agendamento.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_appointment',
      description:
        'Cancela o agendamento do cliente na data e horário indicados. Chame SOMENTE depois de o cliente pedir EXPLICITAMENTE o cancelamento e de confirmar qual agendamento (confirme a data/horário com ele antes).',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: 'Data do agendamento a cancelar, no formato YYYY-MM-DD.',
          },
          time: {
            type: 'string',
            description: 'Horário do agendamento a cancelar, no formato HH:MM (ex.: 14:30).',
          },
        },
        required: ['date', 'time'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reschedule_appointment',
      description:
        'Remarca o agendamento do cliente (data/horário atuais) para uma nova data e horário. Chame SOMENTE depois de o cliente pedir EXPLICITAMENTE a remarcação e confirmar o novo horário (use get_available_slots antes de oferecer).',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: 'Data ATUAL do agendamento, no formato YYYY-MM-DD.',
          },
          time: {
            type: 'string',
            description: 'Horário ATUAL do agendamento, no formato HH:MM (ex.: 14:30).',
          },
          new_date: {
            type: 'string',
            description: 'NOVA data confirmada pelo cliente, no formato YYYY-MM-DD.',
          },
          new_time: {
            type: 'string',
            description: 'NOVO horário confirmado pelo cliente, no formato HH:MM (ex.: 14:30).',
          },
        },
        required: ['date', 'time', 'new_date', 'new_time'],
        additionalProperties: false,
      },
    },
  },
];

/** Data civil 'YYYY-MM-DD'. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
/** 'HH:MM' alinhado aos slots de 30 min. */
const TIME_PATTERN = /^([01]\d|2[0-3]):[03]0$/;

/** Coerção defensiva dos argumentos vindos do modelo — nunca confiar no
 * LLM: valores inválidos viram defaults seguros. Pura (unit-testável). */
export function sanitizeToolArgs(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (name === 'get_faq') {
    const query = typeof args['query'] === 'string' ? args['query'].trim().slice(0, 200) : '';
    return query ? { query } : {};
  }
  if (name === 'get_available_slots') {
    const date =
      typeof args['date'] === 'string' && DATE_PATTERN.test(args['date']) ? args['date'] : '';
    return date ? { date } : {};
  }
  if (name === 'book_appointment') {
    const date =
      typeof args['date'] === 'string' && DATE_PATTERN.test(args['date']) ? args['date'] : '';
    const time =
      typeof args['time'] === 'string' && TIME_PATTERN.test(args['time']) ? args['time'] : '';
    const clientName =
      typeof args['client_name'] === 'string' ? args['client_name'].trim().slice(0, 120) : '';
    const service = typeof args['service'] === 'string' ? args['service'].trim().slice(0, 120) : '';
    const result: Record<string, unknown> = {};
    if (date) result['date'] = date;
    if (time) result['time'] = time;
    if (clientName) result['client_name'] = clientName;
    if (service) result['service'] = service;
    return result;
  }
  if (name === 'cancel_appointment') {
    const date =
      typeof args['date'] === 'string' && DATE_PATTERN.test(args['date']) ? args['date'] : '';
    const time =
      typeof args['time'] === 'string' && TIME_PATTERN.test(args['time']) ? args['time'] : '';
    const result: Record<string, unknown> = {};
    if (date) result['date'] = date;
    if (time) result['time'] = time;
    return result;
  }
  if (name === 'reschedule_appointment') {
    const date =
      typeof args['date'] === 'string' && DATE_PATTERN.test(args['date']) ? args['date'] : '';
    const time =
      typeof args['time'] === 'string' && TIME_PATTERN.test(args['time']) ? args['time'] : '';
    const newDate =
      typeof args['new_date'] === 'string' && DATE_PATTERN.test(args['new_date'])
        ? args['new_date']
        : '';
    const newTime =
      typeof args['new_time'] === 'string' && TIME_PATTERN.test(args['new_time'])
        ? args['new_time']
        : '';
    const result: Record<string, unknown> = {};
    if (date) result['date'] = date;
    if (time) result['time'] = time;
    if (newDate) result['new_date'] = newDate;
    if (newTime) result['new_time'] = newTime;
    return result;
  }
  return {};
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

/** Horários livres: com data → só aquele dia; sem data → próximos dias
 * agrupados (o LLM não faz aritmética de datas — recebe tudo pronto). */
async function runGetAvailableSlots(tenantId: string, date?: string): Promise<ToolResult> {
  if (date) {
    const horarios = await getAvailableSlots(tenantId, date);
    return {
      json: JSON.stringify({
        data: date,
        dia_semana: WEEKDAY_LABELS_PT[weekdayOfDate(date)] ?? '',
        horarios_disponiveis: horarios,
        ...(horarios.length === 0 ? { mensagem: 'Nenhum horário livre nesta data.' } : {}),
      }),
    };
  }
  const days = await getNextAvailableSlots(tenantId);
  return {
    json: JSON.stringify({
      hoje_brasilia: getBrazilDateParts().date,
      dias: days.map((day) => ({
        data: day.data,
        dia_semana: day.dia_semana,
        horarios_disponiveis: day.horarios,
      })),
      ...(days.length === 0
        ? { mensagem: 'A empresa ainda não configurou horários disponíveis na agenda.' }
        : {}),
    }),
  };
}

/** Reserva um horário confirmado pelo cliente. Falha devolve os horários
 * livres do dia para o LLM reofertá-los na MESMA rodada (sem consulta
 * extra). O vínculo contato/conversa vem do ctx (WhatsApp); no chat do
 * painel o agendamento nasce sem vínculo (nome do cliente no texto). */
async function runBookAppointment(
  tenantId: string,
  ctx: AgentToolContext,
  args: { date?: string; time?: string; client_name?: string; service?: string },
): Promise<ToolResult> {
  if (!args.date || !args.time) {
    return { json: JSON.stringify({ sucesso: false, erro: 'data e horário são obrigatórios' }) };
  }

  // Serviço pelo NOME (o modelo não conhece ids): match insensível a
  // maiúsculas; sem match o agendamento segue sem serviço.
  let serviceId: string | undefined;
  let serviceName: string | undefined;
  if (args.service) {
    const service = await prisma.service.findFirst({
      where: { tenantId, active: true, name: { contains: args.service, mode: 'insensitive' } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    });
    if (service) {
      serviceId = service.id;
      serviceName = service.name;
    }
  }

  const clientName = ctx.contactName ?? args.client_name;
  const serviceLabel = serviceName ?? args.service;
  const result = await bookAppointment(tenantId, {
    date: args.date,
    time: args.time,
    ...(ctx.contactId ? { contactId: ctx.contactId } : {}),
    ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
    ...(serviceId ? { serviceId } : {}),
    ...(clientName ? { clientName } : {}),
    ...(serviceLabel ? { serviceName: serviceLabel } : {}),
  });

  if (!result.ok) {
    const horarios = await getAvailableSlots(tenantId, args.date);
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: result.error,
        horarios_disponiveis: horarios,
      }),
    };
  }
  return {
    json: JSON.stringify({
      sucesso: true,
      data: result.date,
      horario: result.time,
      mensagem: `Horário ${result.time} do dia ${formatBrazilDate(result.date)} confirmado.`,
    }),
  };
}

/** Localiza o agendamento do CLIENTE da conversa por data+horário. Sem
 * ctx.contactId (chat do painel) o escopo é o slot do tenant — o chat
 * não tem vínculo de contato (mesma semântica do bookAppointment). */
async function findClientAppointment(
  tenantId: string,
  ctx: AgentToolContext,
  date: string,
  time: string,
): Promise<{ id: string; serviceId: string | null; notes: string | null } | null> {
  const startMinutes = timeLabelToMinutes(time);
  return prisma.appointment.findFirst({
    where: {
      tenantId,
      date,
      startMinutes,
      ...(ctx.contactId ? { contactId: ctx.contactId } : {}),
    },
    select: { id: true, serviceId: true, notes: true },
  });
}

/** Próximos agendamentos do CLIENTE da conversa (a partir de hoje,
 * Brasil). Sem vínculo de contato o canal não consegue escopar — erro
 * honesto em vez de listar agendamentos de terceiros. */
async function runGetUpcomingAppointments(
  tenantId: string,
  ctx: AgentToolContext,
): Promise<ToolResult> {
  if (!ctx.contactId) {
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: 'não há vínculo de cliente nesta conversa para consultar agendamentos',
      }),
    };
  }
  const today = getBrazilDateParts().date;
  const rows = await prisma.appointment.findMany({
    where: { tenantId, contactId: ctx.contactId, date: { gte: today } },
    orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
    select: { date: true, startMinutes: true, service: { select: { name: true } } },
  });
  return {
    json: JSON.stringify({
      total: rows.length,
      agendamentos: rows.map((row) => ({
        data: row.date,
        horario: minutesToTimeLabel(row.startMinutes),
        ...(row.service?.name ? { servico: row.service.name } : {}),
      })),
      ...(rows.length === 0 ? { mensagem: 'O cliente não tem agendamentos futuros.' } : {}),
    }),
  };
}

/** Cancela o agendamento do cliente no horário indicado — só o DELE
 * (where com contactId). Nunca cancela slot de outro cliente. */
async function runCancelAppointment(
  tenantId: string,
  ctx: AgentToolContext,
  args: { date?: string; time?: string },
): Promise<ToolResult> {
  if (!args.date || !args.time) {
    return { json: JSON.stringify({ sucesso: false, erro: 'data e horário são obrigatórios' }) };
  }
  const appointment = await findClientAppointment(tenantId, ctx, args.date, args.time);
  if (!appointment) {
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: 'não há agendamento deste cliente nesse horário',
      }),
    };
  }
  const cancelled = await cancelAppointment(tenantId, appointment.id);
  if (!cancelled) {
    return { json: JSON.stringify({ sucesso: false, erro: 'não foi possível cancelar' }) };
  }
  return {
    json: JSON.stringify({
      sucesso: true,
      mensagem: `Agendamento de ${formatBrazilDate(args.date)} às ${args.time} cancelado.`,
    }),
  };
}

/** Remarca: reserva o NOVO horário primeiro (bookAppointment valida
 * janela/futuro e decide corrida pelo unique) e só então libera o antigo
 * — falha no novo deixa o agendamento original intacto. Mantém serviço e
 * nome do cliente do agendamento original. */
async function runRescheduleAppointment(
  tenantId: string,
  ctx: AgentToolContext,
  args: { date?: string; time?: string; new_date?: string; new_time?: string },
): Promise<ToolResult> {
  if (!args.date || !args.time || !args.new_date || !args.new_time) {
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: 'datas e horários atuais e novos são obrigatórios',
      }),
    };
  }
  const appointment = await findClientAppointment(tenantId, ctx, args.date, args.time);
  if (!appointment) {
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: 'não há agendamento deste cliente nesse horário',
      }),
    };
  }

  const booked = await bookAppointment(tenantId, {
    date: args.new_date,
    time: args.new_time,
    ...(ctx.contactId ? { contactId: ctx.contactId } : {}),
    ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
    ...(appointment.serviceId ? { serviceId: appointment.serviceId } : {}),
    ...(appointment.notes && !ctx.contactId ? { clientName: appointment.notes } : {}),
  });
  if (!booked.ok) {
    const horarios = await getAvailableSlots(tenantId, args.new_date);
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: booked.error,
        horarios_disponiveis: horarios,
      }),
    };
  }

  // Libera o agendamento ANTIGO (linha + notificação vinculada).
  await cancelAppointment(tenantId, appointment.id);

  return {
    json: JSON.stringify({
      sucesso: true,
      data_anterior: args.date,
      horario_anterior: args.time,
      nova_data: booked.date,
      novo_horario: booked.time,
      mensagem: `Agendamento remarcado de ${formatBrazilDate(args.date)} ${args.time} para ${formatBrazilDate(booked.date)} ${booked.time}.`,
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
  ctx: AgentToolContext = {},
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
      case 'get_available_slots':
        json = (
          await runGetAvailableSlots(
            tenantId,
            typeof sanitized['date'] === 'string' ? sanitized['date'] : undefined,
          )
        ).json;
        break;
      case 'book_appointment':
        json = (
          await runBookAppointment(tenantId, ctx, {
            ...(typeof sanitized['date'] === 'string' ? { date: sanitized['date'] } : {}),
            ...(typeof sanitized['time'] === 'string' ? { time: sanitized['time'] } : {}),
            ...(typeof sanitized['client_name'] === 'string'
              ? { client_name: sanitized['client_name'] }
              : {}),
            ...(typeof sanitized['service'] === 'string' ? { service: sanitized['service'] } : {}),
          })
        ).json;
        break;
      case 'get_upcoming_appointments':
        json = (await runGetUpcomingAppointments(tenantId, ctx)).json;
        break;
      case 'cancel_appointment':
        json = (
          await runCancelAppointment(tenantId, ctx, {
            ...(typeof sanitized['date'] === 'string' ? { date: sanitized['date'] } : {}),
            ...(typeof sanitized['time'] === 'string' ? { time: sanitized['time'] } : {}),
          })
        ).json;
        break;
      case 'reschedule_appointment':
        json = (
          await runRescheduleAppointment(tenantId, ctx, {
            ...(typeof sanitized['date'] === 'string' ? { date: sanitized['date'] } : {}),
            ...(typeof sanitized['time'] === 'string' ? { time: sanitized['time'] } : {}),
            ...(typeof sanitized['new_date'] === 'string'
              ? { new_date: sanitized['new_date'] }
              : {}),
            ...(typeof sanitized['new_time'] === 'string'
              ? { new_time: sanitized['new_time'] }
              : {}),
          })
        ).json;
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
 * menor, comportamento e custo idênticos ao atual). A agenda (janelas de
 * disponibilidade) também liga o gate: tenant com grade configurada recebe
 * as tools de agendamento mesmo sem serviços/FAQ.
 */
export async function hasAgentKnowledge(tenantId: string): Promise<boolean> {
  const [tenant, services, faqs, knowledge, windows] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { workingHours: true } }),
    prisma.service.count({ where: { tenantId, active: true } }),
    prisma.faqItem.count({ where: { tenantId, active: true } }),
    prisma.agentKnowledgeItem.count({ where: { tenantId, active: true } }),
    prisma.availabilityWindow.count({ where: { tenantId } }),
  ]);
  return (
    (tenant?.workingHours ?? null) !== null ||
    services > 0 ||
    faqs > 0 ||
    knowledge > 0 ||
    windows > 0
  );
}

/** Contexto de execução das tools — vínculo da conversa/contato quando o
 * turno é do WhatsApp (agendamento sai ligado ao cliente); chat do painel
 * executa sem ctx (agendamento sem vínculo). */
export type AgentToolContext = {
  conversationId?: string;
  contactId?: string;
  /** Nome do contato para a notificação do agendamento. */
  contactName?: string;
};

export type AgentToolSet = {
  definitions: ChatToolDefinition[];
  /** Executor com o tenantId já ligado (closure) — agent-core não vê banco. */
  execute: (name: string, args: Record<string, unknown>) => Promise<string>;
};

/** Conjunto de tools do agente do tenant, pronto para injetar no turno. */
export function buildAgentToolSet(tenantId: string, ctx: AgentToolContext = {}): AgentToolSet {
  return {
    definitions: ALL_AGENT_TOOL_DEFINITIONS,
    execute: (name, args) => executeAgentTool(tenantId, name, args, ctx),
  };
}
