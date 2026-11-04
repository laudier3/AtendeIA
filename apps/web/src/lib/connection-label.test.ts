import { describe, expect, it } from 'vitest';

import { connectionLabel } from './connection-label';

describe('connectionLabel (pt-BR)', () => {
  it('usa o plural para zero e valores maiores que um', () => {
    expect(connectionLabel(0)).toBe('conexões ativas');
    expect(connectionLabel(2)).toBe('conexões ativas');
    expect(connectionLabel(12)).toBe('conexões ativas');
  });

  it('usa o singular apenas para exatamente um', () => {
    expect(connectionLabel(1)).toBe('conexão ativa');
  });
});
