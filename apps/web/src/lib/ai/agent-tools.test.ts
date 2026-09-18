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

  it('args nulos nunca derrubam', () => {
    expect(() => sanitizeToolArgs('get_faq', null as unknown as Record<string, unknown>)).toThrow(
      TypeError,
    );
    expect(sanitizeToolArgs('get_services', {})).toEqual({});
  });
});

describe('ALL_AGENT_TOOL_DEFINITIONS', () => {
  it('expõe exatamente as 4 tools do agente, sem argumentos além de get_faq.query', () => {
    const names = ALL_AGENT_TOOL_DEFINITIONS.map((tool) => tool.function.name);
    expect(names).toEqual(['get_services', 'get_faq', 'get_working_hours', 'get_business_info']);

    const faq = ALL_AGENT_TOOL_DEFINITIONS.find((tool) => tool.function.name === 'get_faq');
    expect(Object.keys(faq?.function.parameters.properties ?? {})).toEqual(['query']);

    for (const tool of ALL_AGENT_TOOL_DEFINITIONS) {
      expect(tool.type).toBe('function');
      expect(tool.function.parameters.additionalProperties).toBe(false);
    }
  });
});
