/**
 * Testes unitários do mascaramento de nomes de indicados (spec §16/§43):
 * o afiliado vê apenas o primeiro nome + "****" — nunca o nome completo
 * nem qualquer dado privado do cliente indicado.
 */
import { describe, expect, it } from 'vitest';
import { maskReferredName } from './mask';

describe('maskReferredName', () => {
  it('mostra apenas o primeiro nome seguido de máscara', () => {
    expect(maskReferredName('João Pereira da Silva')).toBe('João ****');
    expect(maskReferredName('Ana Clara Duarte Costa')).toBe('Ana ****');
  });

  it('nome único continua mascarado (nunca revela sobrenome)', () => {
    expect(maskReferredName('Carlos')).toBe('Carlos ****');
  });

  it('espaços extras no input são normalizados', () => {
    expect(maskReferredName('  Maria  José  ')).toBe('Maria ****');
  });

  it('nome vazio vira placeholder sem quebrar a tabela', () => {
    expect(maskReferredName('')).toBe('—');
    expect(maskReferredName('   ')).toBe('—');
  });

  it('nome com HTML (XSS) é tratado como texto — o componente escapa', () => {
    // A máscara é aplicada sobre o texto puro; a responsabilidade de
    // escapar no render é do React (escapamento automático de string).
    const masked = maskReferredName('<script>alert(1)</script> Souza');
    expect(masked).toBe('<script>alert(1)</script> ****');
    expect(masked).not.toContain('Souza');
  });
});
