/**
 * Programação inteligente (unit — sem banco): a próxima ocorrência de uma
 * janela (dia/hora em BRASÍLIA) é calculada dentro dos limites e nunca
 * antes de now+5min. A parte que lê o histórico (histograma) vive na
 * suíte de integração.
 */
import { describe, expect, it } from 'vitest';

import { MAX_DELAY_MS, MIN_DELAY_MS, nextOccurrence } from './scheduling';

describe('nextOccurrence', () => {
  it('acha a próxima ocorrência DEPOIS de now (nunca no passado)', () => {
    const after = new Date('2026-11-18T15:00:00Z'); // quarta-feira
    const proposed = nextOccurrence(1, 10, after); // segunda, 10h BRT
    expect(proposed.getTime()).toBeGreaterThan(after.getTime());
    expect(proposed.getUTCDay()).toBe(1); // segunda em UTC = segunda
  });

  it('respeita o delay mínimo (nunca envia em menos de 5min)', () => {
    const after = new Date('2026-11-16T12:00:00Z'); // segunda, 09:00 BRT
    const proposed = nextOccurrence(1, 10, after);
    expect(proposed.getTime() - after.getTime()).toBeGreaterThanOrEqual(MIN_DELAY_MS - 60_000);
  });

  it('cai na próxima semana quando o dia já passou', () => {
    const after = new Date('2026-11-18T15:00:00Z'); // quarta
    const proposed = nextOccurrence(2, 9, after); // terça (dia 2) 9h
    expect(proposed.getTime()).toBeGreaterThan(after.getTime() + 4 * 24 * 60 * 60 * 1000);
  });

  it('nunca devolve data além do horizonte máximo razoável', () => {
    const after = new Date('2026-11-18T15:00:00Z');
    const proposed = nextOccurrence(1, 10, after);
    expect(proposed.getTime() - after.getTime()).toBeLessThanOrEqual(MAX_DELAY_MS);
  });

  it('horário BRT: 10h em Brasília vira 13h UTC (sem DST no período)', () => {
    // Em novembro Brasília é UTC-3: segunda 10h BRT = 13h UTC.
    const after = new Date('2026-11-13T00:00:00Z'); // sexta
    const proposed = nextOccurrence(1, 10, after); // segunda seguinte
    expect(proposed.getUTCHours()).toBe(13);
  });
});
