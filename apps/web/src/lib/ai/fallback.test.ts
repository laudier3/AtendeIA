import { describe, expect, it } from 'vitest';

import { generateAgentFallbackReply } from '@/lib/ai/fallback';

const NAME = 'Lia';

describe('generateAgentFallbackReply', () => {
  it('saudação curta → acolhe com o nome do agente e avisa indisponibilidade', () => {
    for (const msg of ['oi', 'Olá', 'bom dia', 'Boa tarde!', 'e aí']) {
      const reply = generateAgentFallbackReply(msg, NAME);
      expect(reply).toContain(NAME);
      expect(reply).toContain('temporariamente');
    }
  });

  it('agradecimento → responde com cortesia e aviso honesto', () => {
    const reply = generateAgentFallbackReply('muito obrigado', NAME);
    expect(reply).toContain('temporariamente');
  });

  it('despedida → se despede', () => {
    const reply = generateAgentFallbackReply('tchau', NAME);
    expect(reply).toContain('Até logo');
  });

  it('mensagem fora das intenções simples → fallback honesto, sem inventar resposta', () => {
    const reply = generateAgentFallbackReply(
      'Quanto custa a consulta de ortodontia do Dr. Silva?',
      NAME,
    );
    expect(reply).toContain('temporariamente indisponível');
    expect(reply).not.toContain('Dr. Silva');
  });

  it('é determinístico por tipo de intenção', () => {
    expect(generateAgentFallbackReply('oi', NAME)).toBe(generateAgentFallbackReply('oi', NAME));
    expect(generateAgentFallbackReply('x', NAME)).toBe(generateAgentFallbackReply('y', NAME));
  });
});
