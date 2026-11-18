/**
 * Regras determinísticas de qualificação (unit — sem banco): conversão
 * CLIENTE por pagamento/agendamento, opt-out FRIO, inatividade INATIVO/
 * RECOVERAVEL e o default suave NEW→QUALIFYING. A IA só refina o que as
 * regras não decidem (force = autoritativo).
 */
import { describe, expect, it } from 'vitest';

import { evaluateCommercialRules, type RuleContext } from './qualification-rules';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

function context(overrides: Partial<RuleContext>): RuleContext {
  return {
    now: NOW,
    currentStage: 'NEW',
    currentType: 'LEAD',
    messageCount: 5,
    lastActivityAt: new Date(NOW.getTime() - 2 * DAY),
    hasPayment: false,
    hasConfirmedAppointment: false,
    optedOut: false,
    ...overrides,
  };
}

describe('evaluateCommercialRules', () => {
  it('pagamento registrado converte para CLIENTE (autoritativo)', () => {
    const decision = evaluateCommercialRules(context({ hasPayment: true }));
    expect(decision.stage).toBe('CLIENT');
    expect(decision.stageReason).toBe('payment');
    expect(decision.force).toBe(true);
  });

  it('agendamento confirmado converte para CLIENTE (autoritativo)', () => {
    const decision = evaluateCommercialRules(
      context({ hasPayment: false, hasConfirmedAppointment: true }),
    );
    expect(decision.stage).toBe('CLIENT');
    expect(decision.stageReason).toBe('appointment.confirmed');
  });

  it('opt-out de marketing força temperatura COLD sem mexer na etapa', () => {
    const decision = evaluateCommercialRules(
      context({ optedOut: true, currentStage: 'INTERESTED' }),
    );
    expect(decision.temperature).toBe('COLD');
    expect(decision.stage).toBeNull();
    expect(decision.force).toBe(true);
  });

  it('contato sem mensagens volta para NEW (idempotente se já está)', () => {
    // Já está NEW → sem mudança (sem evento duplicado no histórico).
    const noChange = evaluateCommercialRules(context({ messageCount: 0, lastActivityAt: null }));
    expect(noChange.stage).toBeNull();
    expect(noChange.temperature).toBeNull();
    expect(noChange.score).toBe(5);

    // Etapa anterior diferente → regra rebaixa para NEW.
    const fromQualifying = evaluateCommercialRules(
      context({ messageCount: 0, lastActivityAt: null, currentStage: 'QUALIFYING' }),
    );
    expect(fromQualifying.stage).toBe('NEW');
    expect(fromQualifying.stageReason).toBe('no_messages');
  });

  it('interessado com conversa parada há >14 dias vira RECOVERABLE', () => {
    const decision = evaluateCommercialRules(
      context({
        currentStage: 'INTERESTED',
        lastActivityAt: new Date(NOW.getTime() - 15 * DAY),
      }),
    );
    expect(decision.stage).toBe('RECOVERABLE');
    expect(decision.stageReason).toBe('rules:recoverable');
    expect(decision.temperature).toBe('WARM');
  });

  it('negociando parado há >14 dias também vira RECOVERABLE', () => {
    const decision = evaluateCommercialRules(
      context({
        currentStage: 'NEGOTIATING',
        lastActivityAt: new Date(NOW.getTime() - 20 * DAY),
      }),
    );
    expect(decision.stage).toBe('RECOVERABLE');
  });

  it('cliente sem atividade há >90 dias vira RECOVERABLE (comprava e parou)', () => {
    const decision = evaluateCommercialRules(
      context({
        currentStage: 'CLIENT',
        currentType: 'CLIENT',
        lastActivityAt: new Date(NOW.getTime() - 100 * DAY),
      }),
    );
    expect(decision.stage).toBe('RECOVERABLE');
    expect(decision.temperature).toBe('WARM');
  });

  it('lead inativo há >30 dias vira INACTIVE com temperatura COLD', () => {
    const decision = evaluateCommercialRules(
      context({ lastActivityAt: new Date(NOW.getTime() - 40 * DAY) }),
    );
    expect(decision.stage).toBe('INACTIVE');
    expect(decision.temperature).toBe('COLD');
  });

  it('cliente inativo entre 30 e 90 dias NÃO é rebaixado para INACTIVE', () => {
    const decision = evaluateCommercialRules(
      context({
        currentStage: 'CLIENT',
        currentType: 'CLIENT',
        lastActivityAt: new Date(NOW.getTime() - 60 * DAY),
      }),
    );
    expect(decision.stage).toBeNull();
  });

  it('contato novo com mensagens recentes entra em QUALIFYING (não autoritativo)', () => {
    const decision = evaluateCommercialRules(
      context({ lastActivityAt: new Date(NOW.getTime() - 1 * DAY) }),
    );
    expect(decision.stage).toBe('QUALIFYING');
    expect(decision.force).toBe(false);
  });

  it('atividade recente e etapa estável não muda nada', () => {
    const decision = evaluateCommercialRules(
      context({ currentStage: 'QUALIFYING', lastActivityAt: new Date(NOW.getTime() - 2 * DAY) }),
    );
    expect(decision.stage).toBeNull();
    expect(decision.temperature).toBeNull();
    expect(decision.force).toBe(false);
  });
});
