/**
 * Testes unitários do núcleo de cálculo do painel (Fase 4) — sem banco,
 * sem mocks: só matemática e formatação pt-BR.
 */
import { describe, expect, it } from 'vitest';
import {
  barRatio,
  bucketByDay,
  clamp,
  formatCount,
  formatDurationMinutes,
  formatPercent,
  formatRating,
  formatRelativeTime,
  growthPercent,
  startOfDay,
} from './analytics-core';

describe('growthPercent', () => {
  it('calcula crescimento positivo e negativo', () => {
    expect(growthPercent(120, 100)).toBeCloseTo(20);
    expect(growthPercent(80, 100)).toBeCloseTo(-20);
  });

  it('retorna null sem base de comparação (anterior = 0)', () => {
    expect(growthPercent(5, 0)).toBeNull();
  });
});

describe('clamp / barRatio', () => {
  it('clamp limita ao intervalo', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
  });

  it('barRatio normaliza e protege contra divisão por zero', () => {
    expect(barRatio(5, 10)).toBe(0.5);
    expect(barRatio(20, 10)).toBe(1);
    expect(barRatio(-5, 10)).toBe(0);
    expect(barRatio(3, 0)).toBe(0);
  });
});

describe('bucketByDay', () => {
  const now = new Date(2026, 8, 1, 12, 0, 0); // 01/09/2026 12:00 local

  it('preenche dias sem evento com zero (7 dias)', () => {
    const events = [
      { createdAt: new Date(2026, 8, 1, 9, 0) }, // hoje
      { createdAt: new Date(2026, 8, 1, 10, 0) }, // hoje
      { createdAt: new Date(2026, 7, 29, 8, 0) }, // 3 dias atrás
    ];
    const buckets = bucketByDay(events, 7, now);
    expect(buckets).toHaveLength(7);
    expect(buckets[6]?.count).toBe(2); // hoje (último balde)
    expect(buckets[3]?.count).toBe(1);
    const zeros = buckets.filter((bucket) => bucket.count === 0);
    expect(zeros).toHaveLength(5);
  });

  it('ignora eventos fora da janela', () => {
    const events = [{ createdAt: new Date(2026, 6, 1, 12, 0) }]; // 2 meses atrás
    const buckets = bucketByDay(events, 7, now);
    expect(buckets.every((bucket) => bucket.count === 0)).toBe(true);
  });

  it('evento na virada do dia cai no balde certo (meia-noite)', () => {
    const events = [{ createdAt: new Date(2026, 7, 26, 0, 0, 0) }]; // exatamente 6 dias atrás à meia-noite
    const buckets = bucketByDay(events, 7, now);
    expect(buckets[0]?.count).toBe(1);
    expect(buckets[1]?.count).toBe(0);
  });

  it('rótulos usam dia/mês pt-BR', () => {
    const buckets = bucketByDay([], 7, now);
    expect(buckets[0]?.label).toMatch(/^\d{2}\/\d{2}$/);
  });
});

describe('startOfDay', () => {
  it('zera hora/minuto/segundo mantendo a data local', () => {
    const result = startOfDay(new Date(2026, 8, 1, 23, 59, 59));
    expect(result.getHours()).toBe(0);
    expect(result.getMinutes()).toBe(0);
    expect(result.getFullYear()).toBe(2026);
    expect(result.getMonth()).toBe(8);
    expect(result.getDate()).toBe(1);
  });
});

describe('formatDurationMinutes', () => {
  it('formata segundos, minutos e horas em pt-BR', () => {
    expect(formatDurationMinutes(null)).toBe('—');
    expect(formatDurationMinutes(-1)).toBe('—');
    expect(formatDurationMinutes(0.5)).toBe('30s');
    expect(formatDurationMinutes(0.9)).toBe('54s');
    expect(formatDurationMinutes(45)).toBe('45min');
    expect(formatDurationMinutes(2.5)).toBe('2min 30s');
    expect(formatDurationMinutes(60)).toBe('1h');
    expect(formatDurationMinutes(80)).toBe('1h 20min');
  });
});

describe('formatação pt-BR', () => {
  it('formatCount usa separador de milhar', () => {
    expect(formatCount(1234)).toBe('1.234');
  });

  it('formatPercent arredonda com 1 casa e null vira "—"', () => {
    expect(formatPercent(12.34)).toBe('12,3%');
    expect(formatPercent(-7)).toBe('-7%');
    expect(formatPercent(null)).toBe('—');
    expect(formatPercent(Number.NaN)).toBe('—');
  });

  it('formatRating arredonda com 1 casa e null vira "—"', () => {
    expect(formatRating(4.567)).toBe('4,6');
    expect(formatRating(null)).toBe('—');
  });

  it('formatRelativeTime usa agora/min/h/d/sem e depois data', () => {
    const now = new Date(2026, 8, 1, 12, 0, 0);
    expect(formatRelativeTime(new Date(2026, 8, 1, 11, 59, 30), now)).toBe('agora');
    expect(formatRelativeTime(new Date(2026, 8, 1, 11, 55, 0), now)).toBe('5min');
    expect(formatRelativeTime(new Date(2026, 8, 1, 10, 0, 0), now)).toBe('2h');
    expect(formatRelativeTime(new Date(2026, 7, 29, 12, 0, 0), now)).toBe('3d');
    expect(formatRelativeTime(new Date(2026, 7, 18, 12, 0, 0), now)).toBe('2sem');
    expect(formatRelativeTime(new Date(2026, 6, 1, 12, 0, 0), now)).toBe('01/07');
  });
});
