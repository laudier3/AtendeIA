/**
 * Funções PURAS da agenda (Fase 6): fuso de Brasília, aritmética de datas
 * civis e o gerador de slots com `now` injetado — sem banco. O container
 * roda em UTC; os testes provam que "hoje" é SEMPRE a data de Brasília
 * (23:59 BRT ainda é o dia civil anterior em UTC).
 */
import { describe, expect, it } from 'vitest';

import {
  addDaysToDate,
  brazilDateTimeToUtc,
  conflictsWithAppointments,
  DEFAULT_AGENDA_SETTINGS,
  formatBrazilDate,
  formatBrazilDateTime,
  generateSlotsForDay,
  getBrazilDateParts,
  isSlotBlocked,
  MAX_SCHEDULE_AHEAD_MS,
  MIN_SCHEDULE_AHEAD_MS,
  minutesToTimeLabel,
  snapDurationToGrid,
  timeLabelToMinutes,
  validateBlockRange,
  validateDurationMinutes,
  weekdayOfDate,
} from '@/lib/agenda/scheduling-core';

describe('getBrazilDateParts (fuso America/Sao_Paulo)', () => {
  it('23:59 BRT = 02:59 UTC do dia seguinte — a data civil é a de Brasília', () => {
    const parts = getBrazilDateParts(new Date('2026-01-10T02:59:00Z'));
    expect(parts.date).toBe('2026-01-09');
    expect(parts.minutes).toBe(23 * 60 + 59);
  });

  it('meia-noite de Brasília vira o dia seguinte e zera os minutos', () => {
    const parts = getBrazilDateParts(new Date('2026-01-10T03:00:00Z'));
    expect(parts.date).toBe('2026-01-10');
    expect(parts.minutes).toBe(0);
    expect(parts.dayOfWeek).toBe(6); // sábado
  });

  it('dia da semana acompanha a data de Brasília (2026-01-09 é sexta)', () => {
    expect(getBrazilDateParts(new Date('2026-01-09T12:00:00Z')).dayOfWeek).toBe(5);
  });
});

describe('weekdayOfDate (data civil, sem fuso)', () => {
  it('2026-01-04 é domingo (0) e 2026-01-10 é sábado (6)', () => {
    expect(weekdayOfDate('2026-01-04')).toBe(0);
    expect(weekdayOfDate('2026-01-10')).toBe(6);
  });
});

describe('addDaysToDate (data civil)', () => {
  it('vira mês, ano e ano bissexto corretamente', () => {
    expect(addDaysToDate('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDaysToDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysToDate('2026-03-01', -1)).toBe('2026-02-28'); // 2026 não é bissexto
    expect(addDaysToDate('2026-02-28', 1)).toBe('2026-03-01');
  });
});

describe('conversores de horário e data', () => {
  it('timeLabelToMinutes ↔ minutesToTimeLabel (roundtrip)', () => {
    expect(timeLabelToMinutes('09:30')).toBe(570);
    expect(minutesToTimeLabel(570)).toBe('09:30');
    expect(timeLabelToMinutes('00:00')).toBe(0);
    expect(minutesToTimeLabel(0)).toBe('00:00');
    expect(minutesToTimeLabel(1440)).toBe('24:00');
  });

  it('formatBrazilDate exibe dd/mm/aaaa', () => {
    expect(formatBrazilDate('2026-10-01')).toBe('01/10/2026');
  });
});

describe('generateSlotsForDay (pura, now injetado)', () => {
  // "Hoje" fixo: 2026-01-09 12:00 BRT (15:00 UTC) — uma sexta-feira.
  const now = new Date('2026-01-09T15:00:00Z');

  it('janela vira slots de 30 min com fim exclusivo', () => {
    expect(
      generateSlotsForDay(
        [{ dayOfWeek: 5, startMinutes: 480, endMinutes: 600 }],
        '2026-01-16',
        now,
      ),
    ).toEqual(['08:00', '08:30', '09:00', '09:30']);
  });

  it('janelas sobrepostas deduplicam (Set)', () => {
    expect(
      generateSlotsForDay(
        [
          { dayOfWeek: 5, startMinutes: 480, endMinutes: 570 },
          { dayOfWeek: 5, startMinutes: 540, endMinutes: 630 },
        ],
        '2026-01-16',
        now,
      ),
    ).toEqual(['08:00', '08:30', '09:00', '09:30', '10:00']);
  });

  it('janela de outro dia da semana é ignorada', () => {
    expect(
      generateSlotsForDay(
        [{ dayOfWeek: 6, startMinutes: 480, endMinutes: 600 }],
        '2026-01-16',
        now,
      ),
    ).toEqual([]);
  });

  it('data passada → vazio', () => {
    expect(
      generateSlotsForDay(
        [{ dayOfWeek: 5, startMinutes: 480, endMinutes: 600 }],
        '2026-01-08',
        now,
      ),
    ).toEqual([]);
  });

  it('data de hoje filtra horários que já passaram (12:00 BRT)', () => {
    expect(
      generateSlotsForDay(
        [{ dayOfWeek: 5, startMinutes: 600, endMinutes: 780 }],
        '2026-01-09',
        now,
      ),
    ).toEqual(['12:30']);
  });
});

describe('campanhas: BRT fixo (UTC-3, sem DST desde 2019)', () => {
  it('00:00 de Brasília = 03:00 UTC', () => {
    expect(brazilDateTimeToUtc('2026-10-01', '00:00').toISOString()).toBe(
      '2026-10-01T03:00:00.000Z',
    );
  });

  it('23:59 de Brasília cai às 02:59 UTC do dia seguinte', () => {
    expect(brazilDateTimeToUtc('2026-09-30', '23:59').toISOString()).toBe(
      '2026-10-01T02:59:00.000Z',
    );
  });

  it('roundtrip: Date UTC → exibição em Brasília', () => {
    expect(formatBrazilDateTime(brazilDateTimeToUtc('2026-10-01', '09:30'))).toBe(
      '01/10/2026 09:30',
    );
    expect(formatBrazilDateTime(brazilDateTimeToUtc('2026-12-31', '23:30'))).toBe(
      '31/12/2026 23:30',
    );
  });

  it('constantes do agendamento: +5min de antecedência e horizonte de 30 dias', () => {
    expect(MIN_SCHEDULE_AHEAD_MS).toBe(5 * 60 * 1000);
    expect(MAX_SCHEDULE_AHEAD_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

describe('validateBlockRange (pausas/férias do profissional — puro)', () => {
  it('dia inteiro (ambos nulos) é válido', () => {
    expect(validateBlockRange({ startMinutes: null, endMinutes: null })).toBeNull();
    // Campos AUSENTES (undefined) também são dia inteiro — o contrato é
    // "null = feriado de dia inteiro" e o chamador pode nem enviar.
    expect(validateBlockRange({})).toBeNull();
  });

  it('faixa alinhada aos 30 min com início antes do fim é válida', () => {
    expect(validateBlockRange({ startMinutes: 720, endMinutes: 780 })).toBeNull();
    expect(validateBlockRange({ startMinutes: 0, endMinutes: 1440 })).toBeNull();
  });

  it('só um dos extremos informado → erro (ou ambos ou nenhum)', () => {
    expect(validateBlockRange({ startMinutes: 720, endMinutes: null })).toMatch(/dois horários/);
    expect(validateBlockRange({ startMinutes: null, endMinutes: 780 })).toMatch(/dois horários/);
  });

  it('início >= fim, fora do dia ou desalinhado dos 30 min → erro', () => {
    expect(validateBlockRange({ startMinutes: 780, endMinutes: 780 })).toMatch(/inválidos/);
    expect(validateBlockRange({ startMinutes: 800, endMinutes: 700 })).toMatch(/inválidos/);
    expect(validateBlockRange({ startMinutes: -30, endMinutes: 60 })).toMatch(/inválidos/);
    expect(validateBlockRange({ startMinutes: 1380, endMinutes: 1500 })).toMatch(/inválidos/);
    expect(validateBlockRange({ startMinutes: 700, endMinutes: 770 })).toMatch(/30 minutos/);
  });
});

describe('isSlotBlocked (puro)', () => {
  const BLOCKS = [
    { date: '2026-01-12', startMinutes: null, endMinutes: null }, // dia inteiro
    { date: '2026-01-13', startMinutes: 600, endMinutes: 720 }, // 10:00–12:00
  ];

  it('dia inteiro bloqueia qualquer slot da data', () => {
    expect(isSlotBlocked(BLOCKS, '2026-01-12', 0)).toBe(true);
    expect(isSlotBlocked(BLOCKS, '2026-01-12', 1410)).toBe(true);
  });

  it('faixa parcial bloqueia só slots contidos nela (fim exclusivo)', () => {
    expect(isSlotBlocked(BLOCKS, '2026-01-13', 600)).toBe(true); // 10:00
    expect(isSlotBlocked(BLOCKS, '2026-01-13', 690)).toBe(true); // 11:30
    expect(isSlotBlocked(BLOCKS, '2026-01-13', 570)).toBe(false); // 09:30 fora
    expect(isSlotBlocked(BLOCKS, '2026-01-13', 720)).toBe(false); // 12:00 começa no fim
  });

  it('outra data ignora os bloqueios', () => {
    expect(isSlotBlocked(BLOCKS, '2026-01-14', 600)).toBe(false);
  });
});

describe('validateDurationMinutes (duração explícita é ESTRITA, sem arredondar)', () => {
  it('múltiplos de 30 entre 30 e 720 são válidos', () => {
    expect(validateDurationMinutes(30)).toBeNull();
    expect(validateDurationMinutes(60)).toBeNull();
    expect(validateDurationMinutes(720)).toBeNull();
  });

  it('fora da faixa ou fora da grade → erro honesto', () => {
    expect(validateDurationMinutes(0)).toMatch(/30 a 720/);
    expect(validateDurationMinutes(750)).toMatch(/30 a 720/);
    expect(validateDurationMinutes(25)).toMatch(/30 a 720/); // abaixo do mínimo
    expect(validateDurationMinutes(45)).toMatch(/múltipla de 30/);
  });
});

describe('snapDurationToGrid (duração DERIVADA arredonda para CIMA)', () => {
  it('já alinhada não muda; não alinhada sobe para a próxima meia hora', () => {
    expect(snapDurationToGrid(30)).toBe(30);
    expect(snapDurationToGrid(40)).toBe(60);
    expect(snapDurationToGrid(61)).toBe(90);
    expect(snapDurationToGrid(20)).toBe(30);
  });

  it('o teto é 720 (12h) — nunca vaza da grade máxima', () => {
    expect(snapDurationToGrid(700)).toBe(720);
    expect(snapDurationToGrid(800)).toBe(720);
  });
});

describe('conflictsWithAppointments (intervalo do CANDIDATO, faixas cruas)', () => {
  // Atendimento existente 09:00–09:30 (faixa crua, SEM re-expandir a
  // folga dele — a folga de quem já está marcado não trava o candidato).
  const occupied = [{ start: 540, end: 570 }];

  it('encostado no fim, sem folga do candidato → livre (back-to-back)', () => {
    expect(conflictsWithAppointments(occupied, 570, 30, 0)).toBe(false);
  });

  it('a MESMA hora com folga de 30 do candidato → conflito', () => {
    expect(conflictsWithAppointments(occupied, 570, 30, 30)).toBe(true);
  });

  it('folga respeitada: 10:00 com folga 30 (fim 09:30 + 30) → livre', () => {
    expect(conflictsWithAppointments(occupied, 600, 30, 30)).toBe(false);
  });

  it('folga de 60 ainda não satisfeita às 10:00 → conflito', () => {
    expect(conflictsWithAppointments(occupied, 600, 30, 60)).toBe(true);
  });

  it('sobreposição pura: começando DENTRO da faixa ocupada → conflito', () => {
    expect(conflictsWithAppointments(occupied, 560, 30, 0)).toBe(true);
  });

  it('mesmo início com duração maior → conflito; encostado no fim é livre (faixa exclusiva)', () => {
    expect(conflictsWithAppointments(occupied, 540, 60, 0)).toBe(true);
    expect(conflictsWithAppointments(occupied, 570, 60, 0)).toBe(false); // back-to-back
  });
});

describe('DEFAULT_AGENDA_SETTINGS (a linha nasce assim no banco)', () => {
  it('valores iniciais: 30 min, sem folga, sem limites, IA com permissões', () => {
    expect(DEFAULT_AGENDA_SETTINGS).toEqual({
      timezone: 'America/Sao_Paulo',
      defaultDurationMinutes: 30,
      defaultGapMinutes: 0,
      minLeadMinutes: 0,
      maxDaysAhead: 0,
      requireClientConfirmation: false,
      aiCanCancel: true,
      aiCanReschedule: true,
      aiAutoAssignProfessional: true,
      evalAfterAiService: true,
      evalAfterBooking: true,
      evalAfterService: true,
      evalAllowEdit: true,
      reminderBeforeMinutes1: null,
      reminderBeforeMinutes2: null,
    });
  });
});
