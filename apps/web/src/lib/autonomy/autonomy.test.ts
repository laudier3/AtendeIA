/**
 * Autonomia (unit — sem banco): parser da janela de horário, verificação
 * de instante permitido (BRT, incluindo janela que atravessa a meia-noite)
 * e o próximo slot permitido — a base dos limites do motor autônomo.
 */
import { describe, expect, it } from 'vitest';

import {
  AUTONOMY_DEFAULTS,
  isWithinAllowedHours,
  nextAllowedSlot,
  parseAllowedHours,
} from './autonomy';

describe('parseAllowedHours', () => {
  it('aceita janela válida e deduplica/sort ordena os dias', () => {
    const parsed = parseAllowedHours({ start: 8, end: 20, weekdays: [6, 1, 1, 3] });
    expect(parsed).toEqual({ start: 8, end: 20, weekdays: [1, 3, 6] });
  });

  it('rejeita hora fora de 0-23, dias vazios ou fora de 0-6', () => {
    expect(parseAllowedHours({ start: 24, end: 20, weekdays: [1] })).toBeNull();
    expect(parseAllowedHours({ start: -1, end: 20, weekdays: [1] })).toBeNull();
    expect(parseAllowedHours({ start: 8, end: 20, weekdays: [] })).toBeNull();
    expect(parseAllowedHours({ start: 8, end: 20, weekdays: [7] })).toBeNull();
    expect(parseAllowedHours(null)).toBeNull();
  });
});

describe('isWithinAllowedHours', () => {
  const weekdaysAll = { start: 8, end: 20, weekdays: [0, 1, 2, 3, 4, 5, 6] };
  const weekdaysBusiness = { start: 8, end: 20, weekdays: [1, 2, 3, 4, 5] };

  it('segunda 10h BRT está dentro; sábado fora (janela comercial)', () => {
    // Segunda 10h BRT = 13h UTC (BRT fixo -3).
    const monday10 = new Date('2026-11-16T13:00:00Z');
    expect(isWithinAllowedHours(monday10, weekdaysBusiness)).toBe(true);
    // Sábado 10h BRT = 13h UTC de 21/11.
    const saturday10 = new Date('2026-11-21T13:00:00Z');
    expect(isWithinAllowedHours(saturday10, weekdaysBusiness)).toBe(false);
  });

  it('antes das 8h e a partir das 20h ficam fora', () => {
    const earlyMonday = new Date('2026-11-16T10:00:00Z'); // 07h BRT
    expect(isWithinAllowedHours(earlyMonday, weekdaysAll)).toBe(false);
    const lateMonday = new Date('2026-11-16T23:30:00Z'); // 20h30 BRT
    expect(isWithinAllowedHours(lateMonday, weekdaysAll)).toBe(false);
  });

  it('janela que atravessa a meia-noite (20h–8h)', () => {
    const overnight = { start: 20, end: 8, weekdays: [0, 1, 2, 3, 4, 5, 6] };
    expect(isWithinAllowedHours(new Date('2026-11-17T00:00:00Z'), overnight)).toBe(true); // 21h BRT
    expect(isWithinAllowedHours(new Date('2026-11-17T09:00:00Z'), overnight)).toBe(true); // 06h BRT
    expect(isWithinAllowedHours(new Date('2026-11-17T15:00:00Z'), overnight)).toBe(false); // 12h BRT
  });

  it('start === end = dia inteiro', () => {
    const allDay = { start: 0, end: 0, weekdays: [0, 1, 2, 3, 4, 5, 6] };
    expect(isWithinAllowedHours(new Date('2026-11-16T13:00:00Z'), allDay)).toBe(true);
  });
});

describe('nextAllowedSlot', () => {
  const business = { start: 8, end: 20, weekdays: [1, 2, 3, 4, 5] };

  it('devolve o próprio instante quando já está dentro da janela', () => {
    const monday10 = new Date('2026-11-16T13:00:00Z'); // seg 10h BRT
    const slot = nextAllowedSlot(monday10, business);
    expect(isWithinAllowedHours(slot, business)).toBe(true);
    expect(slot.getTime()).toBeGreaterThanOrEqual(monday10.getTime());
  });

  it('empurra para a janela seguinte quando está fora (fim de semana)', () => {
    const saturday = new Date('2026-11-21T15:00:00Z'); // sáb 12h BRT
    const slot = nextAllowedSlot(saturday, business);
    expect(isWithinAllowedHours(slot, business)).toBe(true);
    expect(slot.getTime()).toBeGreaterThan(saturday.getTime());
  });

  it('empurra para o dia seguinte quando passou das 20h', () => {
    const late = new Date('2026-11-16T23:30:00Z'); // seg 20h30 BRT
    const slot = nextAllowedSlot(late, business);
    expect(isWithinAllowedHours(slot, business)).toBe(true);
    expect(slot.getTime()).toBeGreaterThan(late.getTime());
    // Terça 08h BRT = 11h UTC.
    expect(slot.getUTCHours()).toBe(11);
  });
});

describe('defaults', () => {
  it('default é ASSISTED e desabilitado (nada executa sozinho sem opt-in)', () => {
    expect(AUTONOMY_DEFAULTS.level).toBe('ASSISTED');
    expect(AUTONOMY_DEFAULTS.enabled).toBe(false);
    expect(AUTONOMY_DEFAULTS.maxMessagesPerDay).toBe(10);
  });
});
