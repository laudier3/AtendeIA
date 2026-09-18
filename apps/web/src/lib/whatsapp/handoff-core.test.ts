import { describe, expect, it } from 'vitest';

import {
  DEFAULT_HANDOFF_MESSAGE,
  detectHandoffRequest,
  normalizeForDetection,
} from '@/lib/whatsapp/handoff-core';

describe('normalizeForDetection', () => {
  it('trima, minúsculas e remove acentos', () => {
    expect(normalizeForDetection('  Atêndente, por favor! ')).toBe('atendente, por favor!');
  });
});

describe('detectHandoffRequest', () => {
  it('pedidos explícitos de humano são detectados', () => {
    for (const message of [
      'preciso falar com um atendente',
      'quero falar com uma pessoa',
      'me chame um gerente',
      'me transfere para um atendente',
      'passa pra um humano',
      'isso não resolveu meu problema',
      'o robô é inútil',
      'falar com alguém de verdade',
      'atendente humano por favor',
    ]) {
      expect(detectHandoffRequest(message), `"${message}" deveria ser handoff`).toBe(true);
    }
  });

  it('mensagens comuns não são handoff', () => {
    for (const message of [
      'olá, tudo bem?',
      'quanto custa a consulta?',
      'qual o horário de funcionamento?',
      'quero agendar para duas pessoas',
      'obrigado pela ajuda',
    ]) {
      expect(detectHandoffRequest(message), `"${message}" não deveria ser handoff`).toBe(false);
    }
  });

  it('aceita acentos e case (mensagem crua)', () => {
    expect(detectHandoffRequest('Quero falar com um ATENDENTE')).toBe(true);
  });

  it('mensagem padrão de confirmação existe e é amigável', () => {
    expect(DEFAULT_HANDOFF_MESSAGE).toContain('atendente humano');
  });
});
