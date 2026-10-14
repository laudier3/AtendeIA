/**
 * Unit do validador de template de Marketing (auditoria Fase 9): função
 * PURA — decide se um template devolvido pelo Graph pode ser usado pelo
 * envio de campanha. Regra central: nunca enviamos com template que não
 * esteja APPROVED/MARKETING no formato exato que o envio preenche (a
 * Meta rejeita na hora H e a política proíbe "forçar" aprovação).
 */
import { describe, expect, it } from 'vitest';

import type { MetaMessageTemplate } from '@/lib/whatsapp/graph';
import { validateMarketingTemplate } from '@/lib/whatsapp/template-validation';

function template(overrides: Partial<MetaMessageTemplate>): MetaMessageTemplate {
  return {
    name: 'oferta_teste',
    status: 'APPROVED',
    category: 'MARKETING',
    language: 'pt_BR',
    components: [
      {
        type: 'BODY',
        text: '🔥 Oferta do dia: {{1}}',
        parameters: [{ type: 'text', text: '{{1}}' }],
      },
    ],
    ...overrides,
  };
}

describe('validateMarketingTemplate', () => {
  it('APPROVED + MARKETING + body com 1 parâmetro {{1}} → ok', () => {
    expect(validateMarketingTemplate(template({}))).toEqual({ ok: true });
  });

  it('componentes extras SEM parâmetros (footer/buttons fixos) → ok', () => {
    expect(
      validateMarketingTemplate(
        template({
          components: [
            {
              type: 'BODY',
              text: '🔥 {{1}}',
              parameters: [{ type: 'text', text: '{{1}}' }],
            },
            { type: 'FOOTER', text: 'Siga a loja no Instagram' },
            { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Ver oferta' }] },
          ],
        }),
      ),
    ).toEqual({ ok: true });
  });

  it('template ausente → não ok com motivo honesto (nunca "forçamos")', () => {
    const result = validateMarketingTemplate(undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('não encontrado');
  });

  it('PENDING (ainda em análise) → não ok com label honesto', () => {
    const result = validateMarketingTemplate(template({ status: 'PENDING' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('ainda em análise');
  });

  it('PAUSED → não ok (pausado por baixa qualidade)', () => {
    const result = validateMarketingTemplate(template({ status: 'PAUSED' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('pausado por baixa qualidade');
  });

  it('DISABLED → não ok (desabilitado pela Meta)', () => {
    const result = validateMarketingTemplate(template({ status: 'DISABLED' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('desabilitado pela Meta');
  });

  it('REJECTED → não ok com o status real no motivo', () => {
    const result = validateMarketingTemplate(template({ status: 'REJECTED' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('REJECTED');
  });

  it('categoria UTILITY → não ok (conteúdo de oferta exige MARKETING)', () => {
    const result = validateMarketingTemplate(template({ category: 'UTILITY' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('MARKETING');
  });

  it('categoria AUTHENTICATION → não ok', () => {
    const result = validateMarketingTemplate(template({ category: 'AUTHENTICATION' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('MARKETING');
  });

  it('body sem parâmetro → não ok (envio preenche exatamente 1 {{1}})', () => {
    const result = validateMarketingTemplate(
      template({
        components: [{ type: 'BODY', text: 'Oferta fixa sem variável' }],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('exatamente 1 parâmetro');
  });

  it('body com 2 parâmetros → não ok', () => {
    const result = validateMarketingTemplate(
      template({
        components: [
          {
            type: 'BODY',
            text: '{{1}} e {{2}}',
            parameters: [
              { type: 'text', text: '{{1}}' },
              { type: 'text', text: '{{2}}' },
            ],
          },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('exatamente 1 parâmetro');
  });

  it('header com parâmetro (mídia variável) → não ok', () => {
    const result = validateMarketingTemplate(
      template({
        components: [
          {
            type: 'BODY',
            text: '🔥 {{1}}',
            parameters: [{ type: 'text', text: '{{1}}' }],
          },
          {
            type: 'HEADER',
            format: 'IMAGE',
            parameters: [{ type: 'image', image: { link: 'https://x.invalid/{{1}}.jpg' } }],
          },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('nenhum outro componente');
  });

  it('components ausente/malformado → não ok (parsing defensivo)', () => {
    const result = validateMarketingTemplate(template({ components: 'não-array' as never }));
    expect(result.ok).toBe(false);
  });
});
