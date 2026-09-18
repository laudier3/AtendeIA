import { describe, expect, it } from 'vitest';

import {
  BUILTIN_COMMANDS,
  DEFAULT_NOT_FOUND_TEXT,
  buildMenuResponse,
  isCommandShaped,
  normalizeCommandText,
  resolveCommand,
  type CustomCommand,
} from '@/lib/ai/commands';

const CUSTOM: CustomCommand[] = [
  { name: 'endereco', description: 'Ver nosso endereço', response: 'Rua das Flores, 123.' },
  { name: 'promocao', response: 'Promoção da semana: 20% OFF.' }, // sem descrição → oculto do menu
];

describe('normalizeCommandText', () => {
  it('trima, minúsculas, sem acentos e espaços colapsados', () => {
    expect(normalizeCommandText('  /Menu   ÁGUA  ')).toBe('/menu agua');
  });
});

describe('isCommandShaped', () => {
  it('prefixo "/" é sempre tentativa de comando', () => {
    expect(isCommandShaped('/xyz', [])).toBe(true);
    expect(isCommandShaped('/endereco', CUSTOM)).toBe(true);
  });

  it('palavra nua reservada é comando; palavra comum não', () => {
    expect(isCommandShaped('menu', [])).toBe(true);
    expect(isCommandShaped('ajuda', [])).toBe(true);
    expect(isCommandShaped('precos', [])).toBe(false);
    expect(isCommandShaped('cancelar', [])).toBe(false);
  });

  it('palavra nua que é nome de comando do tenant é comando', () => {
    expect(isCommandShaped('endereco', CUSTOM)).toBe(true);
    expect(isCommandShaped(normalizeCommandText('Endereço'), CUSTOM)).toBe(true);
  });

  it('frase nunca é comando (vira conversa livre)', () => {
    expect(isCommandShaped('qual o endereço de vocês?', CUSTOM)).toBe(false);
    expect(isCommandShaped('olá, tudo bem?', [])).toBe(false);
  });
});

describe('resolveCommand', () => {
  it('/menu compõe built-ins + comandos do tenant com descrição', () => {
    const result = resolveCommand('/menu', CUSTOM);
    expect(result.type).toBe('reply');
    if (result.type !== 'reply') return;
    for (const command of BUILTIN_COMMANDS) {
      expect(result.body).toContain(`/${command.name} — ${command.description}`);
    }
    expect(result.body).toContain('/endereco — Ver nosso endereço');
    expect(result.body).not.toContain('promocao'); // sem descrição → oculto
  });

  it('palavra nua "menu" resolve igual ao /menu', () => {
    expect(resolveCommand('menu', CUSTOM)).toEqual(resolveCommand('/menu', CUSTOM));
  });

  it('/ajuda responde texto fixo', () => {
    const result = resolveCommand('/ajuda', CUSTOM);
    expect(result.type).toBe('reply');
    if (result.type === 'reply') expect(result.body).toContain('/menu');
  });

  it('comando do tenant responde o texto customizado', () => {
    const result = resolveCommand('/endereco', CUSTOM);
    expect(result).toEqual({ type: 'reply', body: 'Rua das Flores, 123.' });
  });

  it('comando do tenant sobrepõe built-in de mesmo nome', () => {
    const override: CustomCommand[] = [
      { name: 'menu', description: 'x', response: 'Menu próprio!' },
    ];
    const result = resolveCommand('/menu', override);
    expect(result).toEqual({ type: 'reply', body: 'Menu próprio!' });
  });

  it('comando desconhecido → "comando não encontrado"', () => {
    expect(resolveCommand('/xyz', [])).toEqual({ type: 'not-found', body: DEFAULT_NOT_FOUND_TEXT });
    expect(resolveCommand('/  ', [])).toEqual({ type: 'not-found', body: DEFAULT_NOT_FOUND_TEXT });
  });

  it('mensagem comum → not-command (segue para a IA)', () => {
    expect(resolveCommand('Olá, tudo bem?', CUSTOM)).toEqual({ type: 'not-command' });
    expect(resolveCommand('quanto custa a consulta?', CUSTOM)).toEqual({ type: 'not-command' });
  });

  it('aceita acentos e case no nome do comando', () => {
    expect(resolveCommand('/Endereço', CUSTOM)).toEqual({
      type: 'reply',
      body: 'Rua das Flores, 123.',
    });
  });
});

describe('buildMenuResponse', () => {
  it('comandos sem descrição ficam fora do menu e termina com o convite à conversa', () => {
    const menu = buildMenuResponse(CUSTOM);
    expect(menu).not.toContain('promocao');
    expect(menu).toContain('conversar comigo normalmente');
  });
});
