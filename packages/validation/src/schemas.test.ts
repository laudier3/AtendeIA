import { describe, expect, it } from 'vitest';
import {
  campaignSchema,
  chatRequestSchema,
  dateOnlySchema,
  emailSchema,
  loginSchema,
  paginationSchema,
  phoneSchema,
  registerSchema,
  requestPasswordResetSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  searchQuerySchema,
  subscribePlanSchema,
  updateTenantWhatsAppNumberSchema,
  uuidSchema,
  companyInfoSchema,
  serviceCatalogSchema,
  feedbackAdminUpdateSchema,
  feedbackCreateSchema,
  ratingPromptSchema,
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
  // Fase 7: verifyToken saiu do formulário (gerado no servidor); o modo
  // automático acrescenta o checkbox e o nome/telefone descobertos.
  const valid = {
    phoneNumberId: '55119876543210',
    businessAccountId: '12345678901234',
    accessToken: 'EAAG...'.padEnd(40, 'x'),
  };

  it('aceita conexão válida (sem verifyToken — gerado no servidor)', () => {
    const parsed = whatsAppConnectionSchema.parse(valid);
    expect(parsed.phoneNumberId).toBe(valid.phoneNumberId);
    expect('verifyToken' in parsed).toBe(false);
  });

  it('aceita os campos do modo automático (autoSubscribe + nome/telefone)', () => {
    const parsed = whatsAppConnectionSchema.parse({
      ...valid,
      autoSubscribe: 'on',
      displayName: 'A Loja',
      displayPhone: '55119876543210',
    });
    expect(parsed.autoSubscribe).toBe('on');
    expect(parsed.displayName).toBe('A Loja');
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

  it('rejeita displayPhone que não é só dígitos', () => {
    expect(() =>
      whatsAppConnectionSchema.parse({ ...valid, displayPhone: '+55 11 98765' }),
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

describe('requestPasswordResetSchema', () => {
  it('aceita e normaliza um email válido', () => {
    expect(requestPasswordResetSchema.parse({ email: '  Maria@Exemplo.COM ' })).toEqual({
      email: 'maria@exemplo.com',
    });
  });

  it('rejeita email inválido', () => {
    expect(() => requestPasswordResetSchema.parse({ email: 'nao-e-email' })).toThrow();
  });
});

describe('resetPasswordSchema', () => {
  const valid = {
    token: 'token-de-recuperacao-com-mais-de-20-caracteres',
    password: 'SenhaForte123',
    confirmPassword: 'SenhaForte123',
  };

  it('aceita token + senha com confirmação igual', () => {
    expect(resetPasswordSchema.parse(valid).password).toBe('SenhaForte123');
  });

  it('rejeita confirmação diferente', () => {
    expect(() => resetPasswordSchema.parse({ ...valid, confirmPassword: 'OutraSenha123' })).toThrow(
      /não conferem/,
    );
  });

  it('rejeita token curto demais (link adulterado)', () => {
    expect(() => resetPasswordSchema.parse({ ...valid, token: 'curto' })).toThrow(/Link inválido/);
    expect(() => resetPasswordSchema.parse({ ...valid, token: 'x'.repeat(257) })).toThrow();
  });

  it('aplica a política de senha', () => {
    expect(() =>
      resetPasswordSchema.parse({ ...valid, password: 'fraca', confirmPassword: 'fraca' }),
    ).toThrow(/pelo menos/);
  });
});

describe('resendVerificationSchema', () => {
  it('aceita um email válido', () => {
    expect(resendVerificationSchema.parse({ email: 'maria@exemplo.com' }).email).toBe(
      'maria@exemplo.com',
    );
  });

  it('rejeita email inválido', () => {
    expect(() => resendVerificationSchema.parse({ email: '' })).toThrow();
  });
});

describe('campaignSchema', () => {
  const valid = {
    subject: 'Novidades de setembro',
    content: 'Olá!\nLinha dois',
    recipients: 'a@exemplo.com, b@exemplo.com',
    consent: 'on',
  };

  it('aceita campanha válida com consentimento', () => {
    expect(campaignSchema.parse(valid).subject).toBe('Novidades de setembro');
  });

  it('exige o consentimento LGPD (checkbox)', () => {
    expect(() => campaignSchema.parse({ ...valid, consent: undefined })).toThrow(/LGPD/);
  });

  it('aplica limites de assunto, conteúdo e lista', () => {
    expect(() => campaignSchema.parse({ ...valid, subject: 'a' })).toThrow();
    expect(() => campaignSchema.parse({ ...valid, subject: 'x'.repeat(151) })).toThrow();
    expect(() => campaignSchema.parse({ ...valid, content: '' })).toThrow();
    expect(() => campaignSchema.parse({ ...valid, content: 'x'.repeat(5001) })).toThrow();
    expect(() => campaignSchema.parse({ ...valid, recipients: '' })).toThrow();
    expect(() => campaignSchema.parse({ ...valid, recipients: 'x'.repeat(50001) })).toThrow();
  });
});

describe('updateTenantWhatsAppNumberSchema', () => {
  it('aceita número E.164 válido e faz trim', () => {
    expect(
      updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: '+5511999998888' }).whatsappNumber,
    ).toBe('+5511999998888');
    expect(
      updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: '  +5511999998888  ' })
        .whatsappNumber,
    ).toBe('+5511999998888');
  });

  it('aceita vazio (caminho "limpar campo")', () => {
    expect(updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: '' }).whatsappNumber).toBe('');
    expect(updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: '   ' }).whatsappNumber).toBe(
      '',
    );
  });

  it('rejeita formatos fora do E.164', () => {
    expect(() => updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: '11999998888' })).toThrow(
      /formato internacional/,
    );
    expect(() =>
      updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: '+55 (11) 99999-8888' }),
    ).toThrow();
    expect(() => updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: '+5511' })).toThrow();
    expect(() => updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: 'abc' })).toThrow();
    expect(() =>
      updateTenantWhatsAppNumberSchema.parse({ whatsappNumber: `+${'1'.repeat(16)}` }),
    ).toThrow();
  });
});

describe('serviceCatalogSchema', () => {
  it('aceita item completo com preço em centavos, duração e intervalo', () => {
    const parsed = serviceCatalogSchema.parse({
      name: 'Limpeza',
      description: 'Remoção de tártaro',
      priceCents: 15000,
      durationMinutes: 40,
    });
    expect(parsed).toEqual({
      name: 'Limpeza',
      description: 'Remoção de tártaro',
      category: undefined,
      segment: undefined,
      kind: undefined,
      modality: undefined,
      priceCents: 15000,
      durationMinutes: 40,
      gapMinutes: null,
      requirements: undefined,
      internalNotes: undefined,
    });
  });

  it('aceita preço/duração nulos (sob consulta) e campos flexíveis por segmento', () => {
    const parsed = serviceCatalogSchema.parse({
      name: 'Perfume importado',
      kind: 'PRODUCT',
      category: 'Vendas',
    });
    expect(parsed).toEqual({
      name: 'Perfume importado',
      description: undefined,
      category: 'Vendas',
      segment: undefined,
      kind: 'PRODUCT',
      modality: undefined,
      priceCents: null,
      durationMinutes: null,
      gapMinutes: null,
      requirements: undefined,
      internalNotes: undefined,
    });
  });

  it("'' vira null em preço, duração e intervalo (input vazio do client)", () => {
    const parsed = serviceCatalogSchema.parse({
      name: 'Avaliação',
      description: '',
      priceCents: '',
      durationMinutes: '',
      gapMinutes: '',
    });
    expect(parsed.priceCents).toBeNull();
    expect(parsed.durationMinutes).toBeNull();
    expect(parsed.gapMinutes).toBeNull();
  });

  it('rejeita nome curto, preço não-inteiro/negativo, duração fora de 1–1440 e kind inválido', () => {
    expect(() => serviceCatalogSchema.parse({ name: 'A' })).toThrow();
    expect(() => serviceCatalogSchema.parse({ name: 'Avaliação', priceCents: 1.5 })).toThrow();
    expect(() => serviceCatalogSchema.parse({ name: 'Avaliação', priceCents: -1 })).toThrow();
    expect(() => serviceCatalogSchema.parse({ name: 'Avaliação', priceCents: 10000001 })).toThrow();
    expect(() => serviceCatalogSchema.parse({ name: 'Avaliação', durationMinutes: 0 })).toThrow();
    expect(() =>
      serviceCatalogSchema.parse({ name: 'Avaliação', durationMinutes: 1441 }),
    ).toThrow();
    expect(() => serviceCatalogSchema.parse({ name: 'Avaliação', kind: 'SERVICO' })).toThrow();
  });
});

describe('companyInfoSchema', () => {
  const valid = {
    about: 'Clínica odontológica com 10 anos de história.',
    address: 'Rua das Flores, 123',
    workingHours: 'Segunda a sexta, 8h às 18h.',
    paymentMethods: 'Pix e cartão.',
    contact: '(11) 99999-0000',
  };

  it('aceita campos preenchidos com trim', () => {
    const parsed = companyInfoSchema.parse({ ...valid, about: '  Sobre  ' });
    expect(parsed.about).toBe('Sobre');
  });

  it('aceita todos os campos vazios (limpa os dados)', () => {
    const parsed = companyInfoSchema.parse({
      about: '',
      address: '',
      workingHours: '',
      paymentMethods: '',
      contact: '',
    });
    expect(parsed.about).toBe('');
  });

  it('rejeita campos acima dos limites', () => {
    expect(() => companyInfoSchema.parse({ ...valid, about: 'a'.repeat(2001) })).toThrow();
    expect(() => companyInfoSchema.parse({ ...valid, address: 'a'.repeat(301) })).toThrow();
    expect(() => companyInfoSchema.parse({ ...valid, workingHours: 'a'.repeat(301) })).toThrow();
    expect(() => companyInfoSchema.parse({ ...valid, paymentMethods: 'a'.repeat(501) })).toThrow();
    expect(() => companyInfoSchema.parse({ ...valid, contact: 'a'.repeat(301) })).toThrow();
  });
});

describe('dateOnlySchema (agenda — data civil real)', () => {
  it('aceita datas válidas e rejeita formatos errados', () => {
    expect(dateOnlySchema.parse('2026-01-31')).toBe('2026-01-31');
    expect(dateOnlySchema.parse('2026-12-01')).toBe('2026-12-01');
    expect(() => dateOnlySchema.parse('2026/01/31')).toThrow();
    expect(() => dateOnlySchema.parse('01-01-2026')).toThrow();
    expect(() => dateOnlySchema.parse('2026-1-1')).toThrow();
  });

  it('rejeita datas impossíveis que o Date rolaria (30/fev, 32/dez, mês 13)', () => {
    // new Date(Date.UTC(2026, 1, 30)) vira 02/03 — sem o refine, uma linha
    // com data fantasma seria gravada e exibida com outro dia.
    expect(() => dateOnlySchema.parse('2026-02-30')).toThrow();
    expect(() => dateOnlySchema.parse('2026-12-32')).toThrow();
    expect(() => dateOnlySchema.parse('2026-13-01')).toThrow();
    expect(() => dateOnlySchema.parse('2026-04-31')).toThrow();
  });

  it('aceita 29/fev em ano bissexto e rejeita fora dele', () => {
    expect(dateOnlySchema.parse('2028-02-29')).toBe('2028-02-29');
    expect(() => dateOnlySchema.parse('2026-02-29')).toThrow();
  });
});

describe('feedbackCreateSchema (envio pelo painel)', () => {
  const valid = {
    category: 'SUGGESTION',
    title: 'Ideia para o painel',
    description: 'Seria útil um atalho para a agenda direto na home.',
  };

  it('aceita o envio mínimo e não inventa prioridade (default é do serviço)', () => {
    const parsed = feedbackCreateSchema.parse(valid);
    expect(parsed).toEqual(valid);
    expect(parsed.priority).toBeUndefined();
  });

  it('aceita prioridade, nota 1–5 e origem que começa com /', () => {
    expect(
      feedbackCreateSchema.parse({
        ...valid,
        priority: 'HIGH',
        satisfaction: 5,
        sourcePage: '/painel/conversas',
      }),
    ).toMatchObject({ priority: 'HIGH', satisfaction: 5, sourcePage: '/painel/conversas' });
  });

  it('sanitiza caracteres de controle (mantém \\n, \\r e \\t) e aplica trim', () => {
    const parsed = feedbackCreateSchema.parse({
      ...valid,
      title: '  Título\u0007 limpo  ',
      description: 'Linha um\rLinha dois\nLinha três\u0000.',
    });
    expect(parsed.title).toBe('Título limpo');
    expect(parsed.description).toBe('Linha um\rLinha dois\nLinha três.');
  });

  it('rejeita título <5/>120, descrição <10/>5000 e enums desconhecidos', () => {
    expect(() => feedbackCreateSchema.parse({ ...valid, title: 'Cur' })).toThrow(/mín\. 5/);
    expect(() => feedbackCreateSchema.parse({ ...valid, title: 'x'.repeat(121) })).toThrow(
      /máx\. 120/,
    );
    expect(() => feedbackCreateSchema.parse({ ...valid, description: 'curta' })).toThrow(
      /mín\. 10/,
    );
    expect(() => feedbackCreateSchema.parse({ ...valid, description: 'x'.repeat(5001) })).toThrow(
      /máx\. 5000/,
    );
    expect(() => feedbackCreateSchema.parse({ ...valid, category: 'OTHER' })).toThrow();
    expect(() => feedbackCreateSchema.parse({ ...valid, priority: 'URGENT' })).toThrow();
  });

  it('rejeita nota fora de 1–5, não inteira e origem fora do /', () => {
    expect(() => feedbackCreateSchema.parse({ ...valid, satisfaction: 0 })).toThrow(/entre 1 e 5/);
    expect(() => feedbackCreateSchema.parse({ ...valid, satisfaction: 6 })).toThrow();
    expect(() => feedbackCreateSchema.parse({ ...valid, satisfaction: 3.5 })).toThrow();
    expect(() =>
      feedbackCreateSchema.parse({ ...valid, sourcePage: 'https://evil.example' }),
    ).toThrow(/Origem inválida/);
  });
});

describe('feedbackAdminUpdateSchema (triagem do admin)', () => {
  const id = '550e8400-e29b-41d4-a716-446655440000';

  it('aceita status e/ou prioridade com id UUID', () => {
    expect(feedbackAdminUpdateSchema.parse({ id, status: 'IN_ANALYSIS' })).toEqual({
      id,
      status: 'IN_ANALYSIS',
    });
    expect(feedbackAdminUpdateSchema.parse({ id, priority: 'HIGH' })).toEqual({
      id,
      priority: 'HIGH',
    });
  });

  it('rejeita sem mudança alguma, id inválido e valores fora do enum', () => {
    expect(() => feedbackAdminUpdateSchema.parse({ id })).toThrow(/Nada para atualizar/);
    expect(() => feedbackAdminUpdateSchema.parse({ id: 'abc', status: 'COMPLETED' })).toThrow();
    expect(() => feedbackAdminUpdateSchema.parse({ id, status: 'FIXED' })).toThrow();
  });
});

describe('ratingPromptSchema (modal de avaliação do painel)', () => {
  it('aceita dismiss e submit com nota 1–5, com ou sem comentário', () => {
    expect(ratingPromptSchema.parse({ action: 'dismiss' })).toEqual({ action: 'dismiss' });
    expect(ratingPromptSchema.parse({ action: 'submit', rating: 4 })).toEqual({
      action: 'submit',
      rating: 4,
    });
    expect(ratingPromptSchema.parse({ action: 'submit', rating: 5, comment: 'Ótimo!' })).toEqual({
      action: 'submit',
      rating: 5,
      comment: 'Ótimo!',
    });
  });

  it('sanitiza caracteres de controle e aplica trim no comentário', () => {
    const parsed = ratingPromptSchema.parse({
      action: 'submit',
      rating: 3,
      comment: '  Muito bom\u0007 no geral\n  ',
    });
    if (parsed.action === 'dismiss') throw new Error('esperava submit');
    expect(parsed.comment).toBe('Muito bom no geral');
  });

  it('rejeita submit sem nota, nota fora de 1–5/não inteira e ação desconhecida', () => {
    expect(() => ratingPromptSchema.parse({ action: 'submit' })).toThrow();
    expect(() => ratingPromptSchema.parse({ action: 'submit', rating: 0 })).toThrow(/entre 1 e 5/);
    expect(() => ratingPromptSchema.parse({ action: 'submit', rating: 6 })).toThrow();
    expect(() => ratingPromptSchema.parse({ action: 'submit', rating: 3.5 })).toThrow();
    expect(() => ratingPromptSchema.parse({ action: 'other' })).toThrow();
  });

  it('rejeita comentário com mais de 2000 caracteres', () => {
    expect(() =>
      ratingPromptSchema.parse({ action: 'submit', rating: 2, comment: 'x'.repeat(2001) }),
    ).toThrow(/máx\. 2000/);
  });
});
