/**
 * Parse defensivo da qualificação por LLM (unit — sem rede): shape
 * estranho vira null, temperature fora do allowlist é rejeitada,
 * evidências com messageId FORJADO são descartadas, quotes são cortadas
 * e o score é limitado a 0–100. Nada do LLM entra no banco sem passar
 * por aqui.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  analyzeQualificationWithAi,
  parseAiQualification,
  resolveQualificationModel,
} from './qualification-llm';

const MESSAGE_IDS = ['msg-1', 'msg-2'];

function validRaw() {
  return {
    temperature: 'HOT',
    score: 88,
    probability: 0.75,
    signals: {
      intent: 'agendar uma limpeza',
      need: 'clareamento',
      interests: ['limpeza', 'clareamento'],
      objections: ['preço'],
      urgency: 'alta',
    },
    evidence: [
      { messageId: 'msg-1', quote: 'quanto custa a limpeza?' },
      { messageId: 'msg-2', quote: 'quero marcar essa semana' },
    ],
    justification: 'Perguntou preço e pediu para marcar na mesma semana.',
  };
}

describe('parseAiQualification', () => {
  it('aceita o shape válido completo', () => {
    const parsed = parseAiQualification(validRaw(), new Set(MESSAGE_IDS));
    expect(parsed).not.toBeNull();
    expect(parsed?.temperature).toBe('HOT');
    expect(parsed?.score).toBe(88);
    expect(parsed?.probability).toBe(0.75);
    expect(parsed?.evidence).toHaveLength(2);
  });

  it('rejeita temperature fora do allowlist (HOT/WARM/COLD)', () => {
    const parsed = parseAiQualification(
      { ...validRaw(), temperature: 'MORNO' },
      new Set(MESSAGE_IDS),
    );
    expect(parsed).toBeNull();
  });

  it('descarta evidência com messageId forjado (fora da lista coletada)', () => {
    const parsed = parseAiQualification(
      {
        ...validRaw(),
        evidence: [
          { messageId: 'msg-1', quote: 'real' },
          { messageId: 'msg-999-forjado', quote: 'comprou 10 produtos' },
        ],
      },
      new Set(MESSAGE_IDS),
    );
    expect(parsed?.evidence).toHaveLength(1);
    expect(parsed?.evidence[0]?.messageId).toBe('msg-1');
  });

  it('limita o score a 0–100 e a probabilidade a 0–1', () => {
    const parsed = parseAiQualification(
      { ...validRaw(), score: 250, probability: 2.5 },
      new Set(MESSAGE_IDS),
    );
    expect(parsed?.score).toBe(100);
    expect(parsed?.probability).toBe(1);
  });

  it('corta quotes longas a 160 caracteres e mantém no máximo 5 evidências', () => {
    const longQuote = 'x'.repeat(500);
    const parsed = parseAiQualification(
      {
        ...validRaw(),
        evidence: Array.from({ length: 8 }, (_, index) => ({
          messageId: index % 2 === 0 ? 'msg-1' : 'msg-2',
          quote: longQuote,
        })),
      },
      new Set(MESSAGE_IDS),
    );
    expect(parsed?.evidence).toHaveLength(5);
    for (const evidence of parsed?.evidence ?? []) {
      expect(evidence.quote.length).toBeLessThanOrEqual(160);
    }
  });

  it('probability null = sem dados suficientes (mantém null)', () => {
    const parsed = parseAiQualification({ ...validRaw(), probability: null }, new Set(MESSAGE_IDS));
    expect(parsed?.probability).toBeNull();
  });

  it('shape estranho vira null (caller cai nas regras)', () => {
    expect(parseAiQualification(null, new Set(MESSAGE_IDS))).toBeNull();
    expect(parseAiQualification('texto', new Set(MESSAGE_IDS))).toBeNull();
    expect(parseAiQualification({}, new Set(MESSAGE_IDS))).toBeNull();
    expect(parseAiQualification({ temperature: 'HOT' }, new Set(MESSAGE_IDS))).toBeNull();
  });
});

describe('analyzeQualificationWithAi', () => {
  it('extrai markdown e devolve análise + uso real do provider', async () => {
    const provider = {
      name: 'deepseek',
      chatCompletion: vi.fn(async () => ({
        content: '```json\n' + JSON.stringify(validRaw()) + '\n```',
        usage: { promptTokens: 150, completionTokens: 90, totalTokens: 240 },
      })),
    };
    const analysis = await analyzeQualificationWithAi({
      provider,
      transcript: 'Cliente: quanto custa?',
      messageIds: MESSAGE_IDS,
    });
    expect(analysis).not.toBeNull();
    expect(analysis?.qualification.temperature).toBe('HOT');
    expect(analysis?.promptTokens).toBe(150);
    expect(analysis?.completionTokens).toBe(90);
  });

  it('resposta inutilizável vira null sem lançar', async () => {
    const provider = {
      name: 'deepseek',
      chatCompletion: vi.fn(async () => ({
        content: 'não sei responder',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      })),
    };
    const analysis = await analyzeQualificationWithAi({
      provider,
      transcript: 'x',
      messageIds: MESSAGE_IDS,
    });
    expect(analysis).toBeNull();
  });

  it('falha do provider propaga (o caller registra o degradado)', async () => {
    const provider = {
      name: 'deepseek',
      chatCompletion: vi.fn(async () => {
        throw new Error('429');
      }),
    };
    await expect(
      analyzeQualificationWithAi({ provider, transcript: 'x', messageIds: MESSAGE_IDS }),
    ).rejects.toThrow('429');
  });
});

describe('resolveQualificationModel', () => {
  it('respeita o override global AI_MODEL', () => {
    process.env.AI_MODEL = 'deepseek-chat-v3';
    expect(resolveQualificationModel('deepseek')).toBe('deepseek-chat-v3');
    delete process.env.AI_MODEL;
  });

  it('cai no default do provider', () => {
    expect(resolveQualificationModel('deepseek')).toBe('deepseek-chat');
    expect(resolveQualificationModel('openai')).toBe('gpt-4o-mini');
  });
});
