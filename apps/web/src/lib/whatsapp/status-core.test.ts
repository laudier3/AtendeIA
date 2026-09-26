/**
 * Unit do status de entrega — matriz pura de transições monotônicas
 * (sem DB). Regra: SENT < DELIVERED < READ; FAILED é terminal; nunca
 * rebaixa; failed nunca se aplica sobre READ.
 */
import { describe, expect, it } from 'vitest';

import { canAdvanceStatus } from './status-core';

describe('canAdvanceStatus', () => {
  it('null (sem confirmação) aceita qualquer incoming', () => {
    expect(canAdvanceStatus(null, 'sent')).toBe(true);
    expect(canAdvanceStatus(null, 'delivered')).toBe(true);
    expect(canAdvanceStatus(null, 'read')).toBe(true);
    expect(canAdvanceStatus(null, 'failed')).toBe(true);
  });

  it('SENT avança para delivered, read e failed', () => {
    expect(canAdvanceStatus('SENT', 'delivered')).toBe(true);
    expect(canAdvanceStatus('SENT', 'read')).toBe(true);
    expect(canAdvanceStatus('SENT', 'failed')).toBe(true);
  });

  it('DELIVERED avança só para read e failed', () => {
    expect(canAdvanceStatus('DELIVERED', 'read')).toBe(true);
    expect(canAdvanceStatus('DELIVERED', 'failed')).toBe(true);
    expect(canAdvanceStatus('DELIVERED', 'delivered')).toBe(false);
    expect(canAdvanceStatus('DELIVERED', 'sent')).toBe(false);
  });

  it('READ é terminal — nada avança (nem failed)', () => {
    expect(canAdvanceStatus('READ', 'failed')).toBe(false);
    expect(canAdvanceStatus('READ', 'delivered')).toBe(false);
    expect(canAdvanceStatus('READ', 'sent')).toBe(false);
    expect(canAdvanceStatus('READ', 'read')).toBe(false);
  });

  it('FAILED é terminal — nada sai de FAILED', () => {
    expect(canAdvanceStatus('FAILED', 'sent')).toBe(false);
    expect(canAdvanceStatus('FAILED', 'delivered')).toBe(false);
    expect(canAdvanceStatus('FAILED', 'read')).toBe(false);
    expect(canAdvanceStatus('FAILED', 'failed')).toBe(false);
  });

  it('nunca rebaixa (mesmo status ou inferior → false)', () => {
    expect(canAdvanceStatus('SENT', 'sent')).toBe(false);
    expect(canAdvanceStatus('DELIVERED', 'sent')).toBe(false);
  });
});
