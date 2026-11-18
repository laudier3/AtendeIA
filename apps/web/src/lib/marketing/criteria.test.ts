/**
 * Critérios de segmentação (unit — sem banco): o parser defensivo rejeita
 * regras fora do catálogo (vindas do LLM ou do client) e a descrição
 * pt-BR é transparente. A avaliação contra o banco vive na suíte de
 * integração.
 */
import { describe, expect, it } from 'vitest';

import { describeSegmentRule, parseSegmentCriteria, type SegmentCriteria } from './criteria';

describe('parseSegmentCriteria', () => {
  it('aceita regras válidas de todos os tipos', () => {
    const raw = {
      version: 1,
      rules: [
        { kind: 'stage', stage: 'RECOVERABLE' },
        { kind: 'temperature', temperature: 'HOT' },
        { kind: 'client' },
        { kind: 'interested_in', interest: 'limpeza' },
        { kind: 'inactive_days', minDays: 30 },
        { kind: 'inactive_days', minDays: 30, maxDays: 90 },
        { kind: 'bought_service', serviceId: '0a1b2c3d-0000-0000-0000-000000000001' },
        { kind: 'requested_quote' },
        { kind: 'recurring' },
        { kind: 'high_value', minCents: 10000 },
        { kind: 'received_campaign' },
      ],
    };
    const criteria = parseSegmentCriteria(raw);
    expect(criteria).not.toBeNull();
    expect(criteria?.rules).toHaveLength(11);
  });

  it('rejeita stage fora do allowlist (funil controlado)', () => {
    expect(
      parseSegmentCriteria({ version: 1, rules: [{ kind: 'stage', stage: 'HACKED' }] }),
    ).toBeNull();
  });

  it('rejeita temperature fora do allowlist', () => {
    expect(
      parseSegmentCriteria({ version: 1, rules: [{ kind: 'temperature', temperature: 'MORNO' }] }),
    ).toBeNull();
  });

  it('rejeita regra desconhecida (LLM alucinou um tipo)', () => {
    expect(parseSegmentCriteria({ version: 1, rules: [{ kind: 'delete_all' }] })).toBeNull();
    expect(parseSegmentCriteria({ version: 1, rules: [{ kind: 'stage' }] })).toBeNull();
  });

  it('rejeita serviceId que não é UUID (injeção no Prisma)', () => {
    expect(
      parseSegmentCriteria({
        version: 1,
        rules: [{ kind: 'bought_service', serviceId: "'; DROP TABLE --" }],
      }),
    ).toBeNull();
  });

  it('rejeita minDays não positivo e clampa valores absurdos', () => {
    expect(
      parseSegmentCriteria({ version: 1, rules: [{ kind: 'inactive_days', minDays: 0 }] }),
    ).toBeNull();
    const criteria = parseSegmentCriteria({
      version: 1,
      rules: [{ kind: 'inactive_days', minDays: 99999 }],
    });
    expect(criteria?.rules[0]).toEqual({ kind: 'inactive_days', minDays: 3650 });
  });

  it('rejeita shape estranho (null/array/vazio)', () => {
    expect(parseSegmentCriteria(null)).toBeNull();
    expect(parseSegmentCriteria([])).toBeNull();
    expect(parseSegmentCriteria({ version: 1, rules: [] })).toBeNull();
    expect(parseSegmentCriteria({ version: 1, rules: [null] })).toBeNull();
  });

  it('interesse vazio é rejeitado e texto é cortado', () => {
    expect(
      parseSegmentCriteria({ version: 1, rules: [{ kind: 'interested_in', interest: '   ' }] }),
    ).toBeNull();
    const criteria = parseSegmentCriteria({
      version: 1,
      rules: [{ kind: 'interested_in', interest: 'x'.repeat(200) }],
    });
    expect((criteria?.rules[0] as { interest: string }).interest.length).toBe(60);
  });
});

describe('describeSegmentRule', () => {
  it('descreve em pt-BR com transparência', () => {
    const criteria = parseSegmentCriteria({
      version: 1,
      rules: [{ kind: 'stage', stage: 'RECOVERABLE' }],
    }) as SegmentCriteria;
    expect(describeSegmentRule(criteria.rules[0] ?? { kind: 'client' })).toBe(
      'etapa "RECOVERABLE"',
    );
    expect(describeSegmentRule({ kind: 'temperature', temperature: 'HOT' })).toBe(
      'temperatura quente',
    );
    expect(describeSegmentRule({ kind: 'requested_quote' })).toBe(
      'pediu orçamento/preço em alguma conversa',
    );
    expect(describeSegmentRule({ kind: 'high_value', minCents: 5000 })).toBe(
      'alto valor (R$ 50.00 ou mais em pagamentos)',
    );
  });
});
