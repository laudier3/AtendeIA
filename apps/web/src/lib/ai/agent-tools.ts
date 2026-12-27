// ─── Tools da IA por tenant (Fase 6 — spec §9 parcial) ───────────
// Dados de negócio (serviços, FAQ, horário, políticas) consultados em
// TEMPO REAL por function calling — nunca embutidos no prompt estático
// (spec §33: contexto mínimo, anti-alucinação). Worker-safe. Toda query
// filtra SÓ por tenantId: o modelo nunca influencia o escopo (isolamento
// estrutural). Auditoria por execução sem argumentos/resultados (PII).

import { prisma } from '@smartatende/database';
import { isValidCpf, onlyDigits } from '@smartatende/validation';

import {
  bookAppointment,
  cancelAppointment,
  explainNoSlots,
  formatBrazilDate,
  getAvailableSlots,
  getBrazilDateParts,
  getNextAvailableSlots,
  minutesToTimeLabel,
  readAgendaSettings,
  rescheduleAppointment,
  resolveServiceLink,
  timeLabelToMinutes,
  WEEKDAY_LABELS_PT,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';
import { listProfessionals, resolveProfessionalByName } from '@/lib/agenda/professionals';
import { resolveServiceByName } from '@/lib/agenda/services';
import { getCompanyProfile } from '@/lib/company-config-core';
import { COMPANY_INFO_TITLES } from '@/lib/company-config-shared';
import {
  createEvaluationInvite,
  getAiServiceEvaluationEligibility,
  saveEvaluationComment,
} from '@/lib/evaluations/eval-core';
import { requestBookingEvaluationForAppointment } from '@/lib/evaluations/eval-request';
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
        'Lista os serviços e produtos da empresa com preços, duração, categoria e tipo. Use ANTES de citar qualquer serviço, procedimento, preço ou duração. Itens com tipo "produto" NUNCA podem ser agendados — apenas citados/vendidos.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_eligible_professionals',
      description:
        'Lista os profissionais que REALIZAM um serviço específico (procedimentos vinculados e disponíveis). Use quando o cliente quer saber quem faz um procedimento, ou ANTES de agendar com profissional, para nunca oferecer um profissional que não atende o serviço escolhido.',
      parameters: {
        type: 'object',
        properties: {
          service: {
            type: 'string',
            description: 'Nome do serviço desejado (use get_services antes).',
          },
        },
        required: ['service'],
        additionalProperties: false,
      },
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
        'Consulta a agenda da empresa e retorna os horários disponíveis para agendamento (fuso de Brasília). Use SEMPRE antes de oferecer QUALQUER horário ao cliente. Nunca invente horários. Se a empresa atende por profissionais e o cliente escolheu um, informe o nome em professional. Se o cliente escolheu um serviço, informe o nome em service (os horários passam a caber a duração do serviço).',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description:
              'Data opcional no formato YYYY-MM-DD. Sem data, retorna os próximos dias com horários livres.',
          },
          professional: {
            type: 'string',
            description:
              'Nome do profissional escolhido pelo cliente (use list_professionals antes). Opcional: sem ele e havendo profissionais cadastrados, a resposta lista os profissionais.',
          },
          service: {
            type: 'string',
            description:
              'Nome do serviço desejado (use get_services antes). Opcional: filtra pelos profissionais que atendem o serviço e pelos horários que cabem a duração dele.',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_professionals',
      description:
        'Lista os profissionais que atendem nesta empresa (nome, cargo e serviços). Use quando a empresa atende por profissionais e o cliente precisa escolher com quem agendar.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_appointment',
      description:
        'Marca um horário na agenda da empresa. Chame SOMENTE depois de o cliente confirmar explicitamente a data e o horário. Se a reserva falhar, reofereça ao cliente um dos horarios_disponiveis retornados. Se a empresa atende por profissionais e o cliente escolheu um, informe o nome em professional. Para o pré-prontuário, informe motivo/observacoes SOMENTE com o que o cliente REALMENTE disse (nunca invente) e cpf SOMENTE se o cliente forneceu E o serviço exige documento.',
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
          professional: {
            type: 'string',
            description: 'Nome do profissional que vai atender (use list_professionals antes).',
          },
          motivo: {
            type: 'string',
            description:
              'Motivo do atendimento (pré-prontuário). Só o que o cliente realmente disse — nunca invente.',
          },
          observacoes: {
            type: 'string',
            description:
              'Observações iniciais do cliente (pré-prontuário). Só o que o cliente realmente disse — nunca invente.',
          },
          cpf: {
            type: 'string',
            description:
              'CPF do cliente (dígitos ou máscara). Informe SOMENTE se o cliente forneceu E o serviço exige documento — nunca invente.',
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
      name: 'get_upcoming_appointments',
      description:
        'Lista os próximos agendamentos do CLIENTE desta conversa (fuso de Brasília), com status e duração. Use ANTES de cancelar ou remarcar — o cliente pode ter mais de um agendamento.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_appointment_details',
      description:
        'Retorna os DETALHES de um agendamento do CLIENTE desta conversa na data e horário indicados (status, serviço, profissional, duração). Use para informar ao cliente a situação do agendamento dele.',
      parameters: {
        type: 'object',
        properties: {
          date: {
            type: 'string',
            description: 'Data do agendamento, no formato YYYY-MM-DD.',
          },
          time: {
            type: 'string',
            description: 'Horário do agendamento, no formato HH:MM (ex.: 14:30).',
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
  {
    type: 'function',
    function: {
      name: 'request_evaluation',
      description:
        'Registra o pedido de avaliação do atendimento (nota de 1 a 5) ao final de um atendimento REALMENTE concluído — dúvida resolvida sem agendamento envolvido, agendamento CONFIRMADO pelo sistema, ou cliente se despedindo satisfeito. O sistema valida no backend o estado real do agendamento: pedido com agendamento pendente de confirmação, falho ou cancelado antes de confirmar é RECUSADO. O sistema envia a pergunta de nota automaticamente: NÃO escreva a pergunta na sua resposta, apenas continue a conversa naturalmente. Se a ferramenta recusar ou avisar "já registrado", não pergunte a nota por conta própria.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_evaluation_comment',
      description:
        'Salva um comentário que o cliente fez sobre o atendimento (ex.: "adorei o atendimento da Ana"). Use quando o cliente escreve uma OPINIÃO espontânea sobre o serviço, principalmente depois de dar uma nota. NUNCA invente comentário: salve apenas o que o cliente escreveu.',
      parameters: {
        type: 'object',
        properties: {
          comment: {
            type: 'string',
            description: 'O comentário do cliente, com as palavras dele.',
          },
        },
        required: ['comment'],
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
    const professional =
      typeof args['professional'] === 'string' ? args['professional'].trim().slice(0, 120) : '';
    const service = typeof args['service'] === 'string' ? args['service'].trim().slice(0, 120) : '';
    const result: Record<string, unknown> = {};
    if (date) result['date'] = date;
    if (professional) result['professional'] = professional;
    if (service) result['service'] = service;
    return result;
  }
  if (name === 'book_appointment') {
    const date =
      typeof args['date'] === 'string' && DATE_PATTERN.test(args['date']) ? args['date'] : '';
    const time =
      typeof args['time'] === 'string' && TIME_PATTERN.test(args['time']) ? args['time'] : '';
    const clientName =
      typeof args['client_name'] === 'string' ? args['client_name'].trim().slice(0, 120) : '';
    const service = typeof args['service'] === 'string' ? args['service'].trim().slice(0, 120) : '';
    const professional =
      typeof args['professional'] === 'string' ? args['professional'].trim().slice(0, 120) : '';
    const motivo = typeof args['motivo'] === 'string' ? args['motivo'].trim().slice(0, 500) : '';
    const observacoes =
      typeof args['observacoes'] === 'string' ? args['observacoes'].trim().slice(0, 500) : '';
    const cpf = typeof args['cpf'] === 'string' ? args['cpf'].trim().slice(0, 20) : '';
    const result: Record<string, unknown> = {};
    if (date) result['date'] = date;
    if (time) result['time'] = time;
    if (clientName) result['client_name'] = clientName;
    if (service) result['service'] = service;
    if (professional) result['professional'] = professional;
    if (motivo) result['motivo'] = motivo;
    if (observacoes) result['observacoes'] = observacoes;
    if (cpf) result['cpf'] = cpf;
    return result;
  }
  if (name === 'cancel_appointment' || name === 'get_appointment_details') {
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
  if (name === 'get_eligible_professionals') {
    const service = typeof args['service'] === 'string' ? args['service'].trim().slice(0, 120) : '';
    return service ? { service } : {};
  }
  if (name === 'save_evaluation_comment') {
    const comment =
      typeof args['comment'] === 'string' ? args['comment'].trim().slice(0, 1000) : '';
    return comment ? { comment } : {};
  }
  if (name === 'request_evaluation') {
    return {};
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
    select: {
      name: true,
      description: true,
      priceCents: true,
      durationMinutes: true,
      gapMinutes: true,
      kind: true,
      category: true,
      modality: true,
      requirements: true,
      sku: true,
      stockQuantity: true,
      promoPriceCents: true,
    },
  });

  return {
    json: JSON.stringify({
      total: services.length,
      servicos: services.map((service) => ({
        nome: service.name,
        ...(service.category ? { categoria: service.category } : {}),
        // "produto" nunca é agendável — o prompt proíbe oferecer horário.
        tipo: service.kind === 'PRODUCT' ? 'produto' : 'serviço',
        ...(service.modality !== 'IN_PERSON'
          ? { modalidade: SERVICE_MODALITY_LABELS[service.modality] }
          : {}),
        descricao: service.description ? truncateResponse(service.description) : null,
        preco: formatPrice(service.priceCents),
        ...(service.promoPriceCents !== null
          ? { preco_promocional: formatPrice(service.promoPriceCents) }
          : {}),
        ...(service.sku ? { sku: service.sku } : {}),
        ...(service.stockQuantity !== null ? { estoque: service.stockQuantity } : {}),
        ...(service.durationMinutes !== null ? { duracao_min: service.durationMinutes } : {}),
        ...(service.gapMinutes !== null ? { intervalo_pos_min: service.gapMinutes } : {}),
        ...(service.requirements ? { requisitos: truncateResponse(service.requirements) } : {}),
      })),
    }),
  };
}

const SERVICE_MODALITY_LABELS: Record<string, string> = {
  IN_PERSON: 'presencial',
  ONLINE: 'online',
  HOME_VISIT: 'domiciliar',
  OTHER: 'outra',
};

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
  const [rules, info, tenant, profile] = await Promise.all([
    prisma.agentKnowledgeItem.findMany({
      where: { tenantId, active: true, kind: { in: ['POLICY', 'RULE'] } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { title: true, content: true },
    }),
    prisma.agentKnowledgeItem.findMany({
      // Sincronização (out/2026): 'Sobre a empresa' e 'Endereço' têm o
      // CompanyConfig como fonte canônica — chegam via `empresa`
      // (descricao/endereco). O item INFO legado fica FORA para a IA nunca
      // ler dado divergente (a migração de sincronização o desliga).
      where: {
        tenantId,
        active: true,
        kind: 'INFO',
        title: { notIn: [COMPANY_INFO_TITLES.about, COMPANY_INFO_TITLES.address] },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { title: true, content: true },
    }),
    prisma.tenant.findUnique({ where: { id: tenantId }, select: { workingHours: true } }),
    // Configuração obrigatória da empresa (out/2026): mesma fonte de
    // verdade do prompt — identidade cadastrada chega à tool também.
    getCompanyProfile(tenantId).catch(() => null),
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
      empresa: profile
        ? {
            segmento: profile.segment,
            descricao: profile.description,
            site: profile.website,
            email: profile.email,
            telefone: profile.phone,
            endereco: profile.address,
            cidade: profile.city,
            estado: profile.state,
            pais: profile.country,
          }
        : null,
    }),
  };
}

/** Profissionais ATIVOS do tenant — o LLM resolve por nome; a lib valida
 * ativo+tenant na hora de agendar (nunca se confia na escolha do modelo). */
async function runListProfessionals(tenantId: string): Promise<ToolResult> {
  const professionals = await listProfessionals(tenantId);
  return {
    json: JSON.stringify({
      total: professionals.length,
      profissionais: professionals.map((professional) => ({
        nome: professional.name,
        ...(professional.role ? { cargo: professional.role } : {}),
        ...(professional.services.length > 0
          ? { servicos: professional.services.map((service) => service.name) }
          : {}),
      })),
      ...(professionals.length === 0
        ? { mensagem: 'Esta empresa não atende por profissionais.' }
        : {}),
    }),
  };
}

/** Profissionais que REALIZAM um serviço (procedimentos vinculados):
 * a MESMA regra do agendamento (resolveServiceLink): sem vínculos ativos
 * cadastrados, todos os profissionais ativos atendem; com vínculos, só os
 * disponíveis para aquele serviço entram. Resposta honesta quando não há
 * ninguém — o modelo informa sem inventar opções. */
async function runGetEligibleProfessionals(
  tenantId: string,
  service?: string,
): Promise<ToolResult> {
  if (!service) {
    return { json: JSON.stringify({ sucesso: false, erro: 'informe o serviço desejado' }) };
  }
  const resolved = await resolveServiceByName(tenantId, service);
  if (!resolved) {
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: `serviço "${service}" não encontrado no catálogo`,
      }),
    };
  }

  const professionals = await listProfessionals(tenantId);
  const eligible = professionals.filter(
    (professional) =>
      resolveServiceLink(
        // MESMA semântica do agendamento: só associações ATIVAS contam
        // (INACTIVA = vínculo desativado, como se não existisse).
        professional.services
          .filter((link) => link.status === 'ACTIVE')
          .map((link) => ({
            serviceId: link.id,
            available: link.available,
            durationMinutes: link.durationMinutes,
            gapMinutes: link.gapMinutes,
            priceCents: link.priceCents,
          })),
        resolved.id,
      ).eligible,
  );

  if (eligible.length === 0) {
    return {
      json: JSON.stringify({
        sucesso: true,
        servico: resolved.name,
        total: 0,
        mensagem:
          'Nenhum profissional está disponível para realizar este serviço no momento. Informe o cliente com honestidade e ofereça outro serviço ou peça para ele entrar em contato mais tarde.',
      }),
    };
  }

  return {
    json: JSON.stringify({
      sucesso: true,
      servico: resolved.name,
      total: eligible.length,
      profissionais: eligible.map((professional) => ({
        nome: professional.name,
        ...(professional.role ? { cargo: professional.role } : {}),
      })),
    }),
  };
}

/** Horários livres: com data → só aquele dia; sem data → próximos dias
 * agrupados (o LLM não faz aritmética de datas — recebe tudo pronto).
 * Com `professional`, os horários são os DO profissional (grade própria
 * com fallback geral + bloqueios). Com `service`, só entram horários que
 * CABEM a duração do serviço. Empresa com profissionais exige a escolha —
 * a resposta traz a lista para o LLM perguntar ao cliente. */
async function runGetAvailableSlots(
  tenantId: string,
  date?: string,
  professional?: string,
  service?: string,
): Promise<ToolResult> {
  let professionalId: string | undefined;
  if (professional) {
    const resolved = await resolveProfessionalByName(tenantId, professional);
    if (!resolved) {
      return {
        json: JSON.stringify({
          sucesso: false,
          erro: `profissional "${professional}" não encontrado`,
        }),
      };
    }
    professionalId = resolved.id;
  }

  // Serviço pelo NOME → duração (o modelo não conhece ids); a duração do
  // serviço define o tamanho do slot a encaixar.
  let serviceDuration: number | undefined;
  if (service) {
    const resolved = await prisma.service.findFirst({
      where: { tenantId, active: true, name: { contains: service, mode: 'insensitive' } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { durationMinutes: true },
    });
    if (!resolved) {
      return {
        json: JSON.stringify({ sucesso: false, erro: `serviço "${service}" não encontrado` }),
      };
    }
    if (resolved.durationMinutes !== null) serviceDuration = resolved.durationMinutes;
  }

  // Sem profissional informado e a empresa atende por profissionais, a
  // resposta orienta a escolha (horários gerais não existem para ela).
  const professionals = await listProfessionals(tenantId);
  if (!professionalId && professionals.length > 0) {
    return {
      json: JSON.stringify({
        mensagem:
          'Esta empresa atende por profissionais — pergunte ao cliente com quem ele prefere agendar.',
        profissionais: professionals.map((item) => ({
          nome: item.name,
          ...(item.role ? { cargo: item.role } : {}),
        })),
      }),
    };
  }

  const slotOpts = {
    ...(serviceDuration !== undefined ? { durationMinutes: serviceDuration } : {}),
  };
  if (date) {
    const horarios = await getAvailableSlots(tenantId, date, {
      ...(professionalId ? { professionalId } : {}),
      ...slotOpts,
    });
    const reasons =
      horarios.length === 0
        ? await explainNoSlots(tenantId, date, {
            ...(professionalId ? { professionalId } : {}),
          })
        : [];
    return {
      json: JSON.stringify({
        data: date,
        dia_semana: WEEKDAY_LABELS_PT[weekdayOfDate(date)] ?? '',
        horarios_disponiveis: horarios,
        ...(reasons.length > 0
          ? { mensagem: `Nenhum horário livre nesta data. ${reasons.join(' ')}` }
          : {}),
      }),
    };
  }
  const days = await getNextAvailableSlots(tenantId, 3, {
    ...(professionalId ? { professionalId } : {}),
    ...slotOpts,
  });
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
  args: {
    date?: string;
    time?: string;
    client_name?: string;
    service?: string;
    professional?: string;
    motivo?: string;
    observacoes?: string;
    cpf?: string;
  },
): Promise<ToolResult> {
  if (!args.date || !args.time) {
    return { json: JSON.stringify({ sucesso: false, erro: 'data e horário são obrigatórios' }) };
  }

  const settings = await readAgendaSettings(tenantId);
  const professionals = await listProfessionals(tenantId);

  // ─── Coleta obrigatória (espec. de evolução): serviço e profissional ──
  // nunca são assumidos pela IA. A lib exige serviço quando o catálogo tem
  // itens agendáveis, e profissional quando a empresa atende por
  // profissionais SEM auto-atribuição — erros honestos que voltam ao
  // modelo para ele perguntar ao cliente (nada é inventado aqui).

  // Serviço pelo NOME (o modelo não conhece ids): match insensível a
  // maiúsculas via resolveServiceByName (só itens agendáveis: SERVICE/BOTH).
  let serviceId: string | undefined;
  let serviceName: string | undefined;
  let serviceDuration: number | undefined;
  let serviceRequiresDocument = false;
  if (args.service) {
    const service = await resolveServiceByName(tenantId, args.service);
    if (!service) {
      return {
        json: JSON.stringify({
          sucesso: false,
          erro: `serviço "${args.service}" não encontrado no catálogo — confirme com o cliente qual serviço ele quer (use get_services)`,
        }),
      };
    }
    serviceId = service.id;
    serviceName = service.name;
    const details = await prisma.service.findUnique({
      where: { id: service.id },
      select: { durationMinutes: true, requiresDocument: true },
    });
    if (details?.durationMinutes !== null && details?.durationMinutes !== undefined) {
      serviceDuration = details.durationMinutes;
    }
    serviceRequiresDocument = details?.requiresDocument ?? false;
  } else {
    const bookableCount = await prisma.service.count({
      where: { tenantId, active: true, kind: { in: ['SERVICE', 'BOTH'] } },
    });
    if (bookableCount > 0) {
      const horarios = await getAvailableSlots(tenantId, args.date);
      return {
        json: JSON.stringify({
          sucesso: false,
          erro: 'o cliente precisa escolher um serviço/procedimento para agendar (use get_services)',
          horarios_disponiveis: horarios,
        }),
      };
    }
  }

  // Profissional pelo NOME. Sem profissional, a lib exige quando o tenant
  // atende por profissionais e a empresa NÃO auto-atribui.
  let professionalId: string | undefined;
  if (args.professional) {
    const resolved = await resolveProfessionalByName(tenantId, args.professional);
    if (!resolved) {
      return {
        json: JSON.stringify({
          sucesso: false,
          erro: `profissional "${args.professional}" não encontrado`,
        }),
      };
    }
    professionalId = resolved.id;
  } else if (professionals.length > 0 && !settings.aiAutoAssignProfessional) {
    const eligible = serviceId
      ? professionals.filter(
          (professional) =>
            resolveServiceLink(
              professional.services
                .filter((link) => link.status === 'ACTIVE')
                .map((link) => ({
                  serviceId: link.id,
                  available: link.available,
                  durationMinutes: link.durationMinutes,
                  gapMinutes: link.gapMinutes,
                  priceCents: link.priceCents,
                })),
              serviceId,
            ).eligible,
        )
      : professionals;
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: 'a empresa exige a escolha do profissional — pergunte ao cliente com quem ele prefere agendar',
        profissionais: eligible.map((item) => ({ nome: item.name })),
      }),
    };
  }

  // Elegibilidade do PAR (serviço × profissional) — a MESMA regra do
  // agendamento; erro honesto traz as alternativas válidas para o modelo.
  if (serviceId && professionalId) {
    const professional = professionals.find((item) => item.id === professionalId);
    const eligible =
      professional === undefined ||
      resolveServiceLink(
        professional.services
          .filter((link) => link.status === 'ACTIVE')
          .map((link) => ({
            serviceId: link.id,
            available: link.available,
            durationMinutes: link.durationMinutes,
            gapMinutes: link.gapMinutes,
            priceCents: link.priceCents,
          })),
        serviceId,
      ).eligible;
    if (!eligible) {
      const alternatives = professionals.filter(
        (item) =>
          resolveServiceLink(
            item.services
              .filter((link) => link.status === 'ACTIVE')
              .map((link) => ({
                serviceId: link.id,
                available: link.available,
                durationMinutes: link.durationMinutes,
                gapMinutes: link.gapMinutes,
                priceCents: link.priceCents,
              })),
            serviceId,
          ).eligible,
      );
      return {
        json: JSON.stringify({
          sucesso: false,
          erro: `o profissional ${professional?.name ?? 'escolhido'} não realiza este serviço`,
          profissionais_que_atendem: alternatives.map((item) => ({
            nome: item.name,
            ...(item.role ? { cargo: item.role } : {}),
          })),
        }),
      };
    }
  }

  // ─── Pré-prontuário: CPF e nome do contato (LGPD/minimização) ─────────
  // O CPF vive SÓ em Contact.document (dígitos, fonte única) e entra APENAS
  // quando o serviço exige documento E o cliente forneceu um CPF VÁLIDO
  // (dígitos verificadores — isValidCpf) E o contato ainda não tem.
  // Inválido: NADA é salvo, a reserva SEGUE e o modelo avisa o cliente
  // (a empresa coleta depois pelo painel). Sem contato vinculado o CPF
  // não tem onde morar — ignorado (o painel vincula o contato e coleta).
  let cpfProblem: string | null = null;
  const rawCpf = args.cpf?.trim() ?? '';
  if (rawCpf) {
    const digits = onlyDigits(rawCpf);
    if (serviceRequiresDocument && ctx.contactId) {
      if (isValidCpf(digits)) {
        try {
          const contact = await prisma.contact.findFirst({
            where: { id: ctx.contactId, tenantId },
            select: { document: true },
          });
          // Nunca sobrescreve documento existente (índice único por tenant
          // + dado já coletado é a fonte da verdade).
          if (contact && !contact.document) {
            await prisma.contact.update({
              where: { id: ctx.contactId },
              data: { document: digits },
            });
          }
        } catch (error) {
          console.warn('[ai] falha ao salvar CPF do contato:', error);
        }
      } else {
        cpfProblem =
          'o CPF informado não é válido — avise o cliente para conferir (a empresa coletará depois)';
      }
    }
  }

  // Nome mais completo informado NESTA conversa atualiza o contato (o nome
  // curto nunca regride — ex.: a IA pediu e o cliente disse o nome todo).
  const fullName = args.client_name?.trim() ?? '';
  if (
    ctx.contactId &&
    fullName.includes(' ') &&
    (!ctx.contactName || fullName.length > ctx.contactName.length)
  ) {
    try {
      await prisma.contact.update({
        where: { id: ctx.contactId },
        data: { name: fullName.slice(0, 120) },
      });
    } catch (error) {
      console.warn('[ai] falha ao atualizar nome do contato:', error);
    }
  }

  const clientName = ctx.contactName ?? args.client_name;
  const serviceLabel = serviceName ?? args.service;
  const result = await bookAppointment(tenantId, {
    date: args.date,
    time: args.time,
    origin: 'AI',
    ...(ctx.contactId ? { contactId: ctx.contactId } : {}),
    ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
    ...(serviceId ? { serviceId } : {}),
    ...(professionalId ? { professionalId } : {}),
    ...(clientName ? { clientName } : {}),
    ...(serviceLabel ? { serviceName: serviceLabel } : {}),
    // Motivo/observações do pré-prontuário: só o que a IA coletou de fato
    // (a fonte única é o Appointment — o PreChart não duplica o texto).
    ...(args.motivo?.trim() ? { clientReason: args.motivo.trim() } : {}),
    ...(args.observacoes?.trim() ? { clientObservations: args.observacoes.trim() } : {}),
  });

  if (!result.ok) {
    const horarios = await getAvailableSlots(tenantId, args.date, {
      ...(professionalId ? { professionalId } : {}),
      ...(serviceDuration !== undefined ? { durationMinutes: serviceDuration } : {}),
    });
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: result.error,
        horarios_disponiveis: horarios,
        // O agendamento NÃO existe — pedido de avaliação aqui é prematuro.
        nao_solicite_avaliacao: true,
      }),
    };
  }

  // Avaliação pós-agendamento (se a empresa configurou): convite BOOKING
  // idempotente (appt:<id>:booking) — o worker pergunta a nota 1–5 na
  // janela da Meta. SÓ quando o agendamento NASCEU confirmado: com
  // requireClientConfirmation o agendamento nasce PENDING e o convite é
  // criado na transição PENDING→CONFIRMED (updateAppointmentStatus) —
  // nunca antes da confirmação real. Melhor esforço: falha aqui não
  // afeta o agendamento.
  if (ctx.conversationId && !settings.requireClientConfirmation) {
    try {
      await requestBookingEvaluationForAppointment(tenantId, result.appointmentId);
    } catch (error) {
      console.warn('[ai] falha ao solicitar avaliação pós-agendamento:', error);
    }
  }

  // Empresa exige confirmação → o agendamento nasce PENDING e o cliente
  // precisa saber que ainda não está garantido (sem falsa confirmação).
  if (settings.requireClientConfirmation) {
    return {
      json: JSON.stringify({
        sucesso: true,
        data: result.date,
        horario: result.time,
        status: 'PENDENTE',
        mensagem: `Horário ${result.time} do dia ${formatBrazilDate(result.date)} solicitado. A empresa ainda vai confirmar o agendamento.`,
        // Agendamento ainda NÃO confirmado pelo backend — avaliação fica
        // para depois da confirmação (o sistema valida sozinho).
        nao_solicite_avaliacao: true,
        ...(cpfProblem ? { cpf: cpfProblem } : {}),
      }),
    };
  }
  return {
    json: JSON.stringify({
      sucesso: true,
      data: result.date,
      horario: result.time,
      status: 'CONFIRMADO',
      mensagem: `Horário ${result.time} do dia ${formatBrazilDate(result.date)} confirmado.`,
      // A IA NUNCA confirma o pré-prontuário: só o backend sabe se ele foi
      // criado (a criação é idempotente e acontece junto da confirmação).
      nao_confirme_pre_prontuario: true,
      ...(cpfProblem ? { cpf: cpfProblem } : {}),
    }),
  };
}

/**
 * Solicita a avaliação de ATENDIMENTO (AI_SERVICE) ao fim de um
 * atendimento concluído. O BACKEND valida o estado REAL do agendamento
 * antes de aceitar (fonte da verdade — nunca a conversa): agendamento
 * PENDENTE de confirmação ou cancelado antes de confirmar recusa o
 * pedido e o modelo continua ajudando sem perguntar nota. Aceito, cria o
 * convite idempotente (conv:<id>:ai) e o reply-core envia a pergunta de
 * nota LOGO DEPOIS da resposta da IA — o modelo só avisa que o pedido
 * foi registrado. Sem conversa vinculada (chat do painel) a pergunta não
 * pode ser entregue → não perguntar.
 */
async function runRequestEvaluation(tenantId: string, ctx: AgentToolContext): Promise<ToolResult> {
  if (!ctx.conversationId) {
    return {
      json: JSON.stringify({
        sucesso: false,
        mensagem: 'Não pergunte a nota — esta conversa não tem canal para receber a avaliação.',
      }),
    };
  }

  // Gate de elegibilidade no BACKEND: o estado persistido do agendamento
  // decide — pedido prematuro (pendente/cancelado antes de confirmar) é
  // recusado com instrução clara para o modelo continuar o atendimento.
  const eligibility = await getAiServiceEvaluationEligibility(tenantId, ctx.conversationId);
  if (!eligibility.eligible) {
    return {
      json: JSON.stringify({
        sucesso: false,
        mensagem:
          eligibility.reason === 'pending-appointment'
            ? 'Há um agendamento desta conversa AINDA PENDENTE de confirmação pela empresa — NÃO peça avaliação agora. Continue ajudando o cliente normalmente.'
            : 'O agendamento desta conversa foi cancelado ANTES de ser confirmado — NÃO peça avaliação. Continue ajudando o cliente normalmente.',
      }),
    };
  }

  const invite = await createEvaluationInvite({
    tenantId,
    type: 'AI_SERVICE',
    channel: 'WHATSAPP',
    conversationId: ctx.conversationId,
    contactId: ctx.contactId ?? null,
  });
  if (!invite) {
    return {
      json: JSON.stringify({
        sucesso: false,
        mensagem:
          'A empresa desativou a avaliação de atendimento nas configurações — não pergunte nota ao cliente.',
      }),
    };
  }
  if (!invite.created) {
    return {
      json: JSON.stringify({
        sucesso: false,
        mensagem: 'A avaliação deste atendimento já foi registrada — não pergunte nota de novo.',
      }),
    };
  }
  return {
    json: JSON.stringify({
      sucesso: true,
      mensagem:
        'Pedido de avaliação registrado. NÃO escreva a pergunta de nota na sua resposta — o sistema envia a pergunta automaticamente em seguida. Continue a conversa naturalmente.',
    }),
  };
}

/** Comentário ESPONTÂNEO do cliente sobre o atendimento (o modelo nunca
 * inventa comentário): anexa à avaliação mais recente da conversa. */
async function runSaveEvaluationComment(
  tenantId: string,
  ctx: AgentToolContext,
  comment?: string,
): Promise<ToolResult> {
  if (!comment || !ctx.conversationId) {
    return {
      json: JSON.stringify({
        sucesso: false,
        mensagem: 'Não havia comentário para salvar — apenas agradeça o cliente.',
      }),
    };
  }
  const outcome = await saveEvaluationComment({
    tenantId,
    conversationId: ctx.conversationId,
    comment,
  });
  return {
    json: JSON.stringify({
      sucesso: outcome === 'saved',
      mensagem:
        outcome === 'saved'
          ? 'Comentário salvo. Agradeça o cliente de forma breve e natural.'
          : 'Comentário não salvo (sem avaliação registrada ou já comentada) — apenas agradeça o cliente.',
    }),
  };
}

/** Localiza o agendamento do CLIENTE da conversa por data+horário
 * (cancelados ficam de fora — cancelar/remarcar/detalhar só agem em
 * agendamentos vivos). Sem ctx.contactId (chat do painel) o escopo é o
 * slot do tenant — o chat não tem vínculo de contato (mesma semântica do
 * bookAppointment). */
async function findClientAppointment(
  tenantId: string,
  ctx: AgentToolContext,
  date: string,
  time: string,
): Promise<{
  id: string;
  serviceId: string | null;
  professionalId: string | null;
  notes: string | null;
  status: string;
  durationMinutes: number;
  serviceName: string | null;
  professionalName: string | null;
} | null> {
  const startMinutes = timeLabelToMinutes(time);
  const row = await prisma.appointment.findFirst({
    where: {
      tenantId,
      date,
      startMinutes,
      status: { not: 'CANCELLED' },
      ...(ctx.contactId ? { contactId: ctx.contactId } : {}),
    },
    select: {
      id: true,
      serviceId: true,
      professionalId: true,
      notes: true,
      status: true,
      durationMinutes: true,
      service: { select: { name: true } },
      professional: { select: { name: true } },
    },
  });
  if (!row) return null;
  return {
    id: row.id,
    serviceId: row.serviceId,
    professionalId: row.professionalId,
    notes: row.notes,
    status: row.status,
    durationMinutes: row.durationMinutes,
    serviceName: row.service?.name ?? null,
    professionalName: row.professional?.name ?? null,
  };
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
    where: {
      tenantId,
      contactId: ctx.contactId,
      date: { gte: today },
      status: { not: 'CANCELLED' },
    },
    orderBy: [{ date: 'asc' }, { startMinutes: 'asc' }],
    select: {
      date: true,
      startMinutes: true,
      status: true,
      durationMinutes: true,
      service: { select: { name: true } },
      professional: { select: { name: true } },
    },
  });
  return {
    json: JSON.stringify({
      total: rows.length,
      agendamentos: rows.map((row) => ({
        data: row.date,
        horario: minutesToTimeLabel(row.startMinutes),
        status: row.status,
        duracao_min: row.durationMinutes,
        ...(row.service?.name ? { servico: row.service.name } : {}),
        ...(row.professional?.name ? { profissional: row.professional.name } : {}),
      })),
      ...(rows.length === 0 ? { mensagem: 'O cliente não tem agendamentos futuros.' } : {}),
    }),
  };
}

/** Cancela o agendamento do cliente no horário indicado — só o DELE
 * (where com contactId). Nunca cancela slot de outro cliente. Gate das
 * configurações: com aiCanCancel=false a IA responde que não pode (a
 * empresa desabilitou) — nunca burla a regra do tenant. */
async function runCancelAppointment(
  tenantId: string,
  ctx: AgentToolContext,
  args: { date?: string; time?: string },
): Promise<ToolResult> {
  if (!args.date || !args.time) {
    return { json: JSON.stringify({ sucesso: false, erro: 'data e horário são obrigatórios' }) };
  }
  const settings = await readAgendaSettings(tenantId);
  if (!settings.aiCanCancel) {
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: 'a empresa não permite cancelamento pela IA — oriente o cliente a falar com o atendimento',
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
  const cancelled = await cancelAppointment(tenantId, appointment.id, { actorSource: 'IA' });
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

/** Remarca: o NÚCLEO valida o novo slot e cria o novo agendamento na
 * MESMA transação que cancela o antigo (rescheduleAppointment atômico) —
 * falha no novo deixa o agendamento original INTACTO. Mantém contato/
 * serviço/profissional do original e registra o histórico RESCHEDULED.
 * Gate das configurações: aiCanReschedule=false → a IA não remarca. */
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
  const settings = await readAgendaSettings(tenantId);
  if (!settings.aiCanReschedule) {
    return {
      json: JSON.stringify({
        sucesso: false,
        erro: 'a empresa não permite remarcação pela IA — oriente o cliente a falar com o atendimento',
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

  const result = await rescheduleAppointment(
    tenantId,
    appointment.id,
    args.new_date,
    args.new_time,
    {
      actorSource: 'IA',
    },
  );
  if (!result.ok) {
    const horarios = await getAvailableSlots(tenantId, args.new_date, {
      ...(appointment.professionalId ? { professionalId: appointment.professionalId } : {}),
      durationMinutes: appointment.durationMinutes,
    });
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
      data_anterior: args.date,
      horario_anterior: args.time,
      nova_data: result.date,
      novo_horario: result.time,
      mensagem: `Agendamento remarcado de ${formatBrazilDate(args.date)} ${args.time} para ${formatBrazilDate(result.date)} ${result.time}.`,
    }),
  };
}

/** Detalhes do agendamento do CLIENTE na data/horário — a IA informa a
 * situação REAL (status, serviço, profissional, duração) sem inventar. */
async function runGetAppointmentDetails(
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
  return {
    json: JSON.stringify({
      sucesso: true,
      data: args.date,
      horario: args.time,
      status: appointment.status,
      duracao_min: appointment.durationMinutes,
      ...(appointment.serviceName ? { servico: appointment.serviceName } : {}),
      ...(appointment.professionalName ? { profissional: appointment.professionalName } : {}),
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
            typeof sanitized['professional'] === 'string' ? sanitized['professional'] : undefined,
            typeof sanitized['service'] === 'string' ? sanitized['service'] : undefined,
          )
        ).json;
        break;
      case 'list_professionals':
        json = (await runListProfessionals(tenantId)).json;
        break;
      case 'get_eligible_professionals':
        json = (
          await runGetEligibleProfessionals(
            tenantId,
            typeof sanitized['service'] === 'string' ? sanitized['service'] : undefined,
          )
        ).json;
        break;
      case 'request_evaluation':
        json = (await runRequestEvaluation(tenantId, ctx)).json;
        break;
      case 'save_evaluation_comment':
        json = (
          await runSaveEvaluationComment(
            tenantId,
            ctx,
            typeof sanitized['comment'] === 'string' ? sanitized['comment'] : undefined,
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
            ...(typeof sanitized['professional'] === 'string'
              ? { professional: sanitized['professional'] }
              : {}),
            ...(typeof sanitized['motivo'] === 'string' ? { motivo: sanitized['motivo'] } : {}),
            ...(typeof sanitized['observacoes'] === 'string'
              ? { observacoes: sanitized['observacoes'] }
              : {}),
            ...(typeof sanitized['cpf'] === 'string' ? { cpf: sanitized['cpf'] } : {}),
          })
        ).json;
        break;
      case 'get_upcoming_appointments':
        json = (await runGetUpcomingAppointments(tenantId, ctx)).json;
        break;
      case 'get_appointment_details':
        json = (
          await runGetAppointmentDetails(tenantId, ctx, {
            ...(typeof sanitized['date'] === 'string' ? { date: sanitized['date'] } : {}),
            ...(typeof sanitized['time'] === 'string' ? { time: sanitized['time'] } : {}),
          })
        ).json;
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
