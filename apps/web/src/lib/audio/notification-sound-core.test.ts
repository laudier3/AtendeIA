/**
 * Unit da regra de som das notificações — sem DOM, sem Web Audio.
 */
import { describe, expect, it } from 'vitest';

import { shouldPlayNotificationSound } from './notification-sound-core';

describe('shouldPlayNotificationSound', () => {
  it('toca quando a contagem aumenta', () => {
    expect(shouldPlayNotificationSound(0, 1)).toBe(true);
    expect(shouldPlayNotificationSound(2, 5)).toBe(true);
    expect(shouldPlayNotificationSound(9, 10)).toBe(true);
  });

  it('não toca quando diminui ou fica igual', () => {
    expect(shouldPlayNotificationSound(1, 0)).toBe(false);
    expect(shouldPlayNotificationSound(3, 3)).toBe(false);
  });

  it('não toca no estado inicial (anterior = -1)', () => {
    expect(shouldPlayNotificationSound(-1, 0)).toBe(false);
    expect(shouldPlayNotificationSound(-1, 5)).toBe(false);
  });

  it('não toca com contagem inválida', () => {
    expect(shouldPlayNotificationSound(1, -1)).toBe(false);
  });
});
