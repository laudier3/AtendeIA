import { describe, expect, it } from 'vitest';

import { ALL_AGENT_TOOL_DEFINITIONS, sanitizeToolArgs } from '@/lib/ai/agent-tools';

describe('sanitizeToolArgs', () => {
  it('get_faq: aceita query string, trima e limita a 200 caracteres', () => {
    expect(sanitizeToolArgs('get_faq', { query: '  Pagamento  ' })).toEqual({ query: 'Pagamento' });
    expect(sanitizeToolArgs('get_faq', { query: 'x'.repeat(300) })).toEqual({
      query: 'x'.repeat(200),
    });
  });

  it('get_faq: query inválida (não-string/vazia) vira ausente', () => {
    expect(sanitizeToolArgs('get_faq', { query: 42 })).toEqual({});
    expect(sanitizeToolArgs('get_faq', { query: '   ' })).toEqual({});
    expect(sanitizeToolArgs('get_faq', {})).toEqual({});
  });

  it('outras tools: argumentos são descartados (nenhum parâmetro aceito)', () => {
    expect(sanitizeToolArgs('get_services', { query: 'x' })).toEqual({});
    expect(sanitizeToolArgs('get_working_hours', { tenantId: 'de-outro-tenant' })).toEqual({});
  });

  it('get_available_slots: aceita só data YYYY-MM-DD; inválida vira ausente', () => {
    expect(sanitizeToolArgs('get_available_slots', { date: '2026-10-01' })).toEqual({
      date: '2026-10-01',
    });
    expect(sanitizeToolArgs('get_available_slots', { date: '01/10/2026' })).toEqual({});
    // Regex-only: a validação SEMÂNTICA (mês 13) fica na tool, que degrada
    // para 'Nenhum horário livre nesta data' em vez de lançar.
    expect(sanitizeToolArgs('get_available_slots', { date: '2026-13-99' })).toEqual({
      date: '2026-13-99',
    });
    expect(sanitizeToolArgs('get_available_slots', { date: 123 })).toEqual({});
    expect(sanitizeToolArgs('get_available_slots', {})).toEqual({});
  });

  it('book_appointment: valida date/time alinhados ao slot; extras trima e limita', () => {
    expect(
      sanitizeToolArgs('book_appointment', {
        date: '2026-10-01',
        time: '14:30',
        client_name: '  Ana  ',
        service: '  Consulta  ',
      }),
    ).toEqual({ date: '2026-10-01', time: '14:30', client_name: 'Ana', service: 'Consulta' });

    // time fora dos slots de 30 min (14:35) é descartado
    expect(sanitizeToolArgs('book_appointment', { date: '2026-10-01', time: '14:35' })).toEqual({
      date: '2026-10-01',
    });
    // date inválida é descartada
    expect(sanitizeToolArgs('book_appointment', { date: 'hoje', time: '14:30' })).toEqual({
      time: '14:30',
    });
    // names truncados em 120
    expect(
      sanitizeToolArgs('book_appointment', {
        date: '2026-10-01',
        time: '09:00',
        client_name: 'x'.repeat(300),
      }),
    ).toEqual({ date: '2026-10-01', time: '09:00', client_name: 'x'.repeat(120) });
  });

  it('args nulos nunca derrubam', () => {
    expect(() => sanitizeToolArgs('get_faq', null as unknown as Record<string, unknown>)).toThrow(
      TypeError,
    );
    expect(sanitizeToolArgs('get_services', {})).toEqual({});
  });
});

describe('ALL_AGENT_TOOL_DEFINITIONS', () => {
  it('expõe as 14 tools do agente, sem argumentos além dos documentados', () => {
    const names = ALL_AGENT_TOOL_DEFINITIONS.map((tool) => tool.function.name);
    expect(names).toEqual([
      'get_services',
      'get_eligible_professionals',
      'get_faq',
      'get_working_hours',
      'get_business_info',
      'get_available_slots',
      'list_professionals',
      'book_appointment',
      'get_upcoming_appointments',
      'get_appointment_details',
      'cancel_appointment',
      'reschedule_appointment',
      'request_evaluation',
      'save_evaluation_comment',
    ]);

    const faq = ALL_AGENT_TOOL_DEFINITIONS.find((tool) => tool.function.name === 'get_faq');
    expect(Object.keys(faq?.function.parameters.properties ?? {})).toEqual(['query']);

    const slots = ALL_AGENT_TOOL_DEFINITIONS.find(
      (tool) => tool.function.name === 'get_available_slots',
    );
    expect(Object.keys(slots?.function.parameters.properties ?? {})).toEqual([
      'date',
      'professional',
      'service',
    ]);
    expect(slots?.function.parameters.required).toBeUndefined();

    const book = ALL_AGENT_TOOL_DEFINITIONS.find(
      (tool) => tool.function.name === 'book_appointment',
    );
    expect(book?.function.parameters.required).toEqual(['date', 'time']);

    const upcoming = ALL_AGENT_TOOL_DEFINITIONS.find(
      (tool) => tool.function.name === 'get_upcoming_appointments',
    );
    expect(Object.keys(upcoming?.function.parameters.properties ?? {})).toEqual([]);

    const details = ALL_AGENT_TOOL_DEFINITIONS.find(
      (tool) => tool.function.name === 'get_appointment_details',
    );
    expect(details?.function.parameters.required).toEqual(['date', 'time']);

    const cancel = ALL_AGENT_TOOL_DEFINITIONS.find(
      (tool) => tool.function.name === 'cancel_appointment',
    );
    expect(cancel?.function.parameters.required).toEqual(['date', 'time']);

    const reschedule = ALL_AGENT_TOOL_DEFINITIONS.find(
      (tool) => tool.function.name === 'reschedule_appointment',
    );
    expect(reschedule?.function.parameters.required).toEqual([
      'date',
      'time',
      'new_date',
      'new_time',
    ]);

    for (const tool of ALL_AGENT_TOOL_DEFINITIONS) {
      expect(tool.type).toBe('function');
      expect(tool.function.parameters.additionalProperties).toBe(false);
    }
  });
});
