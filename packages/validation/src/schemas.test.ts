import { describe, expect, it } from 'vitest';
import {
  chatRequestSchema,
  emailSchema,
  loginSchema,
  paginationSchema,
  phoneSchema,
  registerSchema,
  searchQuerySchema,
  subscribePlanSchema,
  uuidSchema,
  whatsAppConnectionSchema,
} from './schemas';

describe('uuidSchema', () => {
  it('aceita um UUID v4 válido', () => {
    expect(uuidSchema.parse('550e8400-e29b-41d4-a716-446655440000')).toBe(
      '550e8400-e29b-41d4-a716-446655440000',
    );
  });

  it('rejeita valores que não são UUID', () => {
    for (const value of ['', 'abc', '123', '550e8400e29b41d4a716446655440000', 42]) {
      expect(() => uuidSchema.parse(value)).toThrow();
    }
  });
});

describe('emailSchema', () => {
  it('normaliza e aceita um email válido', () => {
    expect(emailSchema.parse('  Maria.Silva@Exemplo.COM ')).toBe('maria.silva@exemplo.com');
  });

  it('rejeita emails inválidos', () => {
    for (const value of [
      '',
      'not-an-email',
      '@dominio.com',
      'a@',
      'a@b',
      `${'a'.repeat(250)}@x.com`,
    ]) {
      expect(() => emailSchema.parse(value)).toThrow();
    }
  });
});

describe('phoneSchema', () => {
  it('aceita telefone E.164', () => {
    expect(phoneSchema.parse('+5511999998888')).toBe('+5511999998888');
  });

  it('rejeita formatos locais e letras', () => {
    for (const value of ['11999998888', '+55 (11) 99999-8888', '+5511', 'abc', '']) {
      expect(() => phoneSchema.parse(value)).toThrow();
    }
  });
});

describe('paginationSchema', () => {
  it('aplica defaults quando vazio', () => {
    expect(paginationSchema.parse({})).toEqual({ page: 1, pageSize: 20 });
  });

  it('faz coerce de strings numéricas', () => {
    expect(paginationSchema.parse({ page: '3', pageSize: '50' })).toEqual({
      page: 3,
      pageSize: 50,
    });
  });

  it('rejeita página zero, negativa e pageSize acima do limite', () => {
    expect(() => paginationSchema.parse({ page: 0 })).toThrow();
    expect(() => paginationSchema.parse({ page: -1 })).toThrow();
    expect(() => paginationSchema.parse({ pageSize: 101 })).toThrow();
  });
});

describe('searchQuerySchema', () => {
  it('aceita texto e faz trim', () => {
    expect(searchQuerySchema.parse('  olá  ')).toBe('olá');
  });

  it('rejeita texto acima de 200 caracteres', () => {
    expect(() => searchQuerySchema.parse('a'.repeat(201))).toThrow();
  });
});

describe('registerSchema', () => {
  const valid = {
    name: 'Maria Silva',
    email: 'Maria@Exemplo.com',
    password: 'Senha123',
    companyName: 'Clínica Vida',
  };

  it('aceita um cadastro válido e normaliza o email', () => {
    expect(registerSchema.parse(valid).email).toBe('maria@exemplo.com');
  });

  it('aceita planCode opcional', () => {
    expect(registerSchema.parse({ ...valid, planCode: 'PRO' }).planCode).toBe('PRO');
  });

  it('rejeita senha fraca: curta, sem maiúscula ou sem número', () => {
    for (const password of ['abc12345', 'ABCDEFGH', 'abcdefgh', 'Abc1', '']) {
      expect(() => registerSchema.parse({ ...valid, password })).toThrow();
    }
  });

  it('rejeita email, nome ou empresa vazios', () => {
    for (const bad of [
      { ...valid, email: 'invalido' },
      { ...valid, name: 'A' },
      { ...valid, companyName: '' },
    ]) {
      expect(() => registerSchema.parse(bad)).toThrow();
    }
  });
});

describe('loginSchema', () => {
  it('aceita email e senha válidos', () => {
    expect(loginSchema.parse({ email: 'Maria@Exemplo.com', password: 'Senha123' }).email).toBe(
      'maria@exemplo.com',
    );
  });

  it('rejeita email inválido ou senha vazia', () => {
    expect(() => loginSchema.parse({ email: 'x', password: 'Senha123' })).toThrow();
    expect(() => loginSchema.parse({ email: 'maria@exemplo.com', password: '' })).toThrow();
  });
});

describe('subscribePlanSchema', () => {
  it('aceita planCode válido', () => {
    expect(subscribePlanSchema.parse({ planCode: 'PRO' })).toEqual({ planCode: 'PRO' });
  });

  it('rejeita planCode vazio, longo demais ou que não é string', () => {
    for (const planCode of ['', 'a'.repeat(41), 42]) {
      expect(() => subscribePlanSchema.parse({ planCode })).toThrow();
    }
  });
});

describe('whatsAppConnectionSchema', () => {
  const valid = {
    phoneNumberId: '55119876543210',
    businessAccountId: '12345678901234',
    accessToken: 'EAAG...'.padEnd(40, 'x'),
    verifyToken: 'token-seguro-123',
  };

  it('aceita conexão válida', () => {
    const parsed = whatsAppConnectionSchema.parse(valid);
    expect(parsed.phoneNumberId).toBe(valid.phoneNumberId);
  });

  it('rejeita IDs que não são só dígitos (8–64)', () => {
    for (const phoneNumberId of ['1234567', 'abc12345', '55 11 98765', `${'1'.repeat(65)}`, '']) {
      expect(() => whatsAppConnectionSchema.parse({ ...valid, phoneNumberId })).toThrow();
    }
    for (const businessAccountId of ['1234567', 'abc12345678', '']) {
      expect(() => whatsAppConnectionSchema.parse({ ...valid, businessAccountId })).toThrow();
    }
  });

  it('rejeita accessToken curto demais', () => {
    expect(() =>
      whatsAppConnectionSchema.parse({ ...valid, accessToken: 'a'.repeat(19) }),
    ).toThrow();
  });

  it('rejeita verifyToken curto demais', () => {
    expect(() =>
      whatsAppConnectionSchema.parse({ ...valid, verifyToken: 'a'.repeat(7) }),
    ).toThrow();
  });
});

describe('chatRequestSchema', () => {
  const valid = {
    messages: [
      { role: 'assistant', content: 'Olá! Como posso ajudar?' },
      { role: 'user', content: 'Quero agendar uma consulta.' },
    ],
  };

  it('aceita histórico válido (última mensagem do usuário)', () => {
    const parsed = chatRequestSchema.parse(valid);
    expect(parsed.messages).toHaveLength(2);
  });

  it('aceita conversationId opcional quando é UUID', () => {
    expect(
      chatRequestSchema.parse({ ...valid, conversationId: '550e8400-e29b-41d4-a716-446655440000' })
        .conversationId,
    ).toBe('550e8400-e29b-41d4-a716-446655440000');
  });

  it('rejeita conversa sem mensagens ou com papel inválido', () => {
    expect(() => chatRequestSchema.parse({ messages: [] })).toThrow();
    expect(() =>
      chatRequestSchema.parse({ messages: [{ role: 'system', content: 'x' }] }),
    ).toThrow();
  });

  it('rejeita quando a última mensagem não é do usuário', () => {
    expect(() =>
      chatRequestSchema.parse({
        messages: [
          { role: 'user', content: 'oi' },
          { role: 'assistant', content: 'olá!' },
        ],
      }),
    ).toThrow();
  });

  it('rejeita conteúdo vazio ou acima de 4000 caracteres', () => {
    expect(() =>
      chatRequestSchema.parse({ messages: [{ role: 'user', content: '   ' }] }),
    ).toThrow();
    expect(() =>
      chatRequestSchema.parse({ messages: [{ role: 'user', content: 'a'.repeat(4001) }] }),
    ).toThrow();
  });

  it('rejeita histórico acima de 40 mensagens', () => {
    const messages = Array.from({ length: 41 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `mensagem ${i}`,
    }));
    expect(() => chatRequestSchema.parse({ messages })).toThrow();
  });

  it('rejeita conversationId que não é UUID', () => {
    expect(() => chatRequestSchema.parse({ ...valid, conversationId: 'abc' })).toThrow();
  });
});
