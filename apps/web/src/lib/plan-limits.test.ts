/**
 * Unit da fonte única de limites de plano (Feature 4): leitura tipada
 * com fallback central — valores ausentes, inválidos (string/negativo/
 * não-finito) caem no default; JSONs válidos passam intactos.
 */
import { describe, expect, it } from 'vitest';

import { PLAN_LIMIT_DEFAULTS, PLAN_LIMIT_KEYS, readPlanLimit, readPlanLimits } from './plan-limits';

describe('readPlanLimit', () => {
  it('lê valores válidos do JSON do plano', () => {
    const limits = { users: 2, whatsappNumbers: 1, professionals: 5, campaignsPerMonth: 10 };
    expect(readPlanLimit(limits, 'users')).toBe(2);
    expect(readPlanLimit(limits, 'professionals')).toBe(5);
    expect(readPlanLimit(limits, 'campaignsPerMonth')).toBe(10);
  });

  it('chave ausente → default central (nunca NaN)', () => {
    expect(readPlanLimit({}, 'professionals')).toBe(PLAN_LIMIT_DEFAULTS.professionals);
    expect(readPlanLimit(null, 'whatsappNumbers')).toBe(PLAN_LIMIT_DEFAULTS.whatsappNumbers);
    expect(readPlanLimit(undefined, 'users')).toBe(PLAN_LIMIT_DEFAULTS.users);
  });

  it('valores inválidos caem no default', () => {
    expect(readPlanLimit({ professionals: '5' }, 'professionals')).toBe(
      PLAN_LIMIT_DEFAULTS.professionals,
    );
    expect(readPlanLimit({ professionals: -1 }, 'professionals')).toBe(
      PLAN_LIMIT_DEFAULTS.professionals,
    );
    expect(readPlanLimit({ professionals: Infinity }, 'professionals')).toBe(
      PLAN_LIMIT_DEFAULTS.professionals,
    );
    expect(readPlanLimit('não é objeto', 'users')).toBe(PLAN_LIMIT_DEFAULTS.users);
  });

  it('arredonda para baixo (2.9 vira 2) e aceita 0 (limite duro)', () => {
    expect(readPlanLimit({ campaignsPerMonth: 2.9 }, 'campaignsPerMonth')).toBe(2);
    expect(readPlanLimit({ campaignsPerMonth: 0 }, 'campaignsPerMonth')).toBe(0);
  });
});

describe('readPlanLimits', () => {
  it('devolve TODAS as chaves com fallback por chave', () => {
    const all = readPlanLimits({ professionals: 7 });
    expect(Object.keys(all).sort()).toEqual([...PLAN_LIMIT_KEYS].sort());
    expect(all.professionals).toBe(7);
    expect(all.whatsappNumbers).toBe(PLAN_LIMIT_DEFAULTS.whatsappNumbers);
  });
});
