// ─── Regras determinísticas de qualificação (Inteligência Comercial) ──
// Sinais ÓBVIOS nunca dependem de LLM: pagamento/agendamento confirmado =
// CLIENTE; opt-out = FRIO; inatividade = INATIVO/RECUPERAVEL. A IA só
// refina o que as regras não decidem. Puro (worker-safe, testável sem
// banco) — a aplicação ao banco vive em qualification.ts.

import type { ContactStageKey, TemperatureKey } from './stages';

export type RuleContext = {
  now: Date;
  currentStage: ContactStageKey;
  currentType: 'LEAD' | 'CLIENT';
  messageCount: number;
  lastActivityAt: Date | null;
  hasPayment: boolean;
  hasConfirmedAppointment: boolean;
  optedOut: boolean;
};

export type RuleDecision = {
  /** Etapa imposta pela regra (null = regra não decide etapa). */
  stage: ContactStageKey | null;
  stageReason: string | null;
  temperature: TemperatureKey | null;
  score: number | null;
  /** true = decisão autoritativa — a análise da IA NÃO pode sobrescrever. */
  force: boolean;
  justification: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function daysSince(last: Date | null, now: Date): number | null {
  if (!last) return null;
  return (now.getTime() - last.getTime()) / DAY_MS;
}

/**
 * Avalia os sinais determinísticos do contato. Ordem importa: conversão
 * (CLIENTE) e opt-out vencem; inatividade vem antes do default suave.
 */
export function evaluateCommercialRules(ctx: RuleContext): RuleDecision {
  // 1. Conversão real: pagamento PAID ou agendamento confirmado/concluído.
  if (ctx.hasPayment || ctx.hasConfirmedAppointment) {
    const recent = (ctx.lastActivityAt?.getTime() ?? 0) >= ctx.now.getTime() - 14 * DAY_MS;
    return {
      stage: 'CLIENT',
      stageReason: ctx.hasPayment ? 'payment' : 'appointment.confirmed',
      temperature: recent ? 'HOT' : 'WARM',
      score: recent ? 90 : 70,
      force: true,
      justification: ctx.hasPayment
        ? 'Tem pagamento registrado — cliente convertido.'
        : 'Tem agendamento confirmado — cliente convertido.',
    };
  }

  // 2. Opt-out de marketing: temperatura FRIO (a etapa permanece).
  if (ctx.optedOut) {
    return {
      stage: null,
      stageReason: null,
      temperature: 'COLD',
      score: Math.min(ctx.currentStage === 'CLIENT' ? 50 : 20, 50),
      force: true,
      justification: 'Pediu para não receber campanhas de marketing (opt-out).',
    };
  }

  // 3. Nunca conversou: etapa NEW, sem temperatura (não há o que medir).
  if (ctx.messageCount === 0) {
    return {
      stage: ctx.currentStage === 'NEW' ? null : 'NEW',
      stageReason: 'no_messages',
      temperature: null,
      score: 5,
      force: true,
      justification: 'Sem mensagens no WhatsApp — sem sinais comerciais ainda.',
    };
  }

  const inactiveDays = daysSince(ctx.lastActivityAt, ctx.now);

  // 4a. Interesse demonstrado + conversa parada há >14 dias → recuperável
  //     ("perguntou preço e sumiu", "iniciou negociação e parou").
  if (
    inactiveDays !== null &&
    inactiveDays > 14 &&
    (ctx.currentStage === 'INTERESTED' || ctx.currentStage === 'NEGOTIATING')
  ) {
    return {
      stage: 'RECOVERABLE',
      stageReason: 'rules:recoverable',
      temperature: 'WARM',
      score: 45,
      force: true,
      justification: `Demonstrou interesse e a conversa parou há mais de 14 dias — oportunidade de recuperação.`,
    };
  }

  // 4b. Cliente que deixou de comprar/falar há >90 dias → recuperável
  //     ("comprava frequentemente, mas deixou de comprar").
  if (inactiveDays !== null && inactiveDays > 90 && ctx.currentStage === 'CLIENT') {
    return {
      stage: 'RECOVERABLE',
      stageReason: 'rules:recoverable',
      temperature: 'WARM',
      score: 40,
      force: true,
      justification: 'Cliente sem atividade há mais de 90 dias — oportunidade de recuperação.',
    };
  }

  // 4c. Inatividade geral (>30 dias) → INATIVO (não rebaixa CLIENTE aqui —
  //     o caso do cliente é o 4b; INACTIVE vale para leads/interessados).
  if (inactiveDays !== null && inactiveDays > 30 && ctx.currentStage !== 'CLIENT') {
    return {
      stage: 'INACTIVE',
      stageReason: 'rules:inactive',
      temperature: 'COLD',
      score: 20,
      force: true,
      justification: `Sem atividade há mais de 30 dias — contato inativo.`,
    };
  }

  // 5. Default suave: contato novo com mensagens recentes entra em
  //    qualificação (a IA pode refinar — não é decisão autoritativa).
  if (ctx.currentStage === 'NEW' && inactiveDays !== null && inactiveDays <= 7) {
    return {
      stage: 'QUALIFYING',
      stageReason: 'rules:qualifying',
      temperature: 'WARM',
      score: 30,
      force: false,
      justification: 'Contato com mensagens recentes — em qualificação.',
    };
  }

  return {
    stage: null,
    stageReason: null,
    temperature: null,
    score: null,
    force: false,
    justification: 'Sem mudança determinística — sinais estáveis.',
  };
}

/** Score determinístico por etapa (usado quando não há score melhor). */
export const STAGE_BASE_SCORES: Record<ContactStageKey, number> = {
  NEW: 5,
  QUALIFYING: 30,
  INTERESTED: 55,
  NEGOTIATING: 75,
  CLIENT: 90,
  INACTIVE: 20,
  RECOVERABLE: 45,
  LOST: 5,
};
