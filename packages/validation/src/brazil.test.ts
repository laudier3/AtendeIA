/**
 * Unit da validação brasileira: CPF/CNPJ matemáticos (nunca só contagem),
 * máscaras parciais/completas (apresentação), CEP e telefone. Números
 * conhecidos de teste (válidos) e inválidos clássicos.
 */
import { describe, expect, it } from 'vitest';

import {
  isValidBrPhone,
  isValidCep,
  isValidCnpj,
  isValidCpf,
  isValidCpfOrCnpj,
  maskBrPhone,
  maskCep,
  maskCnpj,
  maskCpf,
  maskCpfOrCnpj,
  onlyDigits,
} from './brazil';
import { updateProfileSchema } from './schemas';

describe('onlyDigits', () => {
  it('remove máscara e lixo', () => {
    expect(onlyDigits('111.444.777-35')).toBe('11144477735');
    expect(onlyDigits(' 11.222.333/0001-81 ')).toBe('11222333000181');
  });
});

describe('isValidCpf', () => {
  it('aceita CPFs válidos (com ou sem máscara)', () => {
    expect(isValidCpf('111.444.777-35')).toBe(true);
    expect(isValidCpf('52998224725')).toBe(true);
    expect(isValidCpf('935.411.347-80')).toBe(true);
  });

  it('rejeita dígitos repetidos (111.111.111-11)', () => {
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCpf('000.000.000-00')).toBe(false);
  });

  it('rejeita dígito verificador errado e tamanho errado', () => {
    expect(isValidCpf('111.444.777-36')).toBe(false);
    expect(isValidCpf('1114447773')).toBe(false);
    expect(isValidCpf('111444777351')).toBe(false);
  });
});

describe('isValidCnpj', () => {
  it('aceita CNPJs válidos (com ou sem máscara)', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('04252011000110')).toBe(true);
  });

  it('rejeita dígitos repetidos (00.000.000/0000-00)', () => {
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);
  });

  it('rejeita dígito verificador errado e tamanho errado', () => {
    expect(isValidCnpj('11.222.333/0001-82')).toBe(false);
    expect(isValidCnpj('1122233300018')).toBe(false);
  });
});

describe('isValidCpfOrCnpj', () => {
  it('detecta pelo tamanho: 11 → CPF, 14 → CNPJ', () => {
    expect(isValidCpfOrCnpj('111.444.777-35')).toBe(true);
    expect(isValidCpfOrCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCpfOrCnpj('12345678901')).toBe(false); // 11 dígitos, DV errado
    expect(isValidCpfOrCnpj('12345')).toBe(false);
  });
});

describe('máscaras', () => {
  it('CPF completa e parcial', () => {
    expect(maskCpf('11144477735')).toBe('111.444.777-35');
    expect(maskCpf('1114')).toBe('111.4');
  });

  it('CNPJ completa e parcial', () => {
    expect(maskCnpj('11222333000181')).toBe('11.222.333/0001-81');
    expect(maskCnpj('11222')).toBe('11.222');
  });

  it('CPF/CNPJ automática por tamanho', () => {
    expect(maskCpfOrCnpj('11144477735')).toBe('111.444.777-35');
    expect(maskCpfOrCnpj('11222333000181')).toBe('11.222.333/0001-81');
    expect(maskCpfOrCnpj('112223330001')).toBe('11.222.333/0001'); // 12 dígitos → CNPJ parcial
  });

  it('CEP completa e parcial', () => {
    expect(maskCep('01001000')).toBe('01001-000');
    expect(maskCep('01001')).toBe('01001');
  });

  it('telefone: 11 dígitos celular, 10 fixo', () => {
    expect(maskBrPhone('11999998888')).toBe('(11) 99999-8888');
    expect(maskBrPhone('1133334444')).toBe('(11) 3333-4444');
    expect(maskBrPhone('1199')).toBe('(11) 99');
  });
});

describe('isValidCep / isValidBrPhone', () => {
  it('CEP: 8 dígitos (máscara tolerada)', () => {
    expect(isValidCep('01001-000')).toBe(true);
    expect(isValidCep('01001000')).toBe(true);
    expect(isValidCep('0100')).toBe(false);
    expect(isValidCep('0100100a')).toBe(false);
  });

  it('telefone: 10–11 dígitos', () => {
    expect(isValidBrPhone('(11) 99999-8888')).toBe(true);
    expect(isValidBrPhone('11999998888')).toBe(true);
    expect(isValidBrPhone('1133334444')).toBe(true);
    expect(isValidBrPhone('119')).toBe(false);
  });
});

describe('updateProfileSchema', () => {
  const valid = {
    name: 'Ana Souza',
    phone: '11999998888',
    documentType: 'CPF',
    document: '11144477735',
    zipCode: '01001000',
    address: 'Praça da Sé',
    addressNumber: '1',
    complement: '',
    neighborhood: 'Sé',
    city: 'São Paulo',
    state: 'sp',
    country: 'Brasil',
  };

  it('aceita perfil válido e normaliza a UF para maiúsculas', () => {
    const parsed = updateProfileSchema.parse(valid);
    expect(parsed.state).toBe('SP');
  });

  it('aceita todos os campos vazios (perfil mínimo: só o nome)', () => {
    const parsed = updateProfileSchema.parse({
      name: 'Ana',
      phone: '',
      documentType: '',
      document: '',
      zipCode: '',
      address: '',
      addressNumber: '',
      complement: '',
      neighborhood: '',
      city: '',
      state: '',
      country: '',
    });
    expect(parsed.name).toBe('Ana');
  });

  it('rejeita CPF matematicamente inválido', () => {
    const result = updateProfileSchema.safeParse({ ...valid, document: '11111111111' });
    expect(result.success).toBe(false);
  });

  it('rejeita CNPJ com tipo CPF (inconsistência)', () => {
    const result = updateProfileSchema.safeParse({
      ...valid,
      documentType: 'CPF',
      document: '11222333000181',
    });
    expect(result.success).toBe(false);
  });

  it('rejeita documento sem tipo e tipo sem documento', () => {
    expect(
      updateProfileSchema.safeParse({ ...valid, documentType: '', document: '11144477735' })
        .success,
    ).toBe(false);
    expect(
      updateProfileSchema.safeParse({ ...valid, documentType: 'CPF', document: '' }).success,
    ).toBe(false);
  });

  it('rejeita CEP com letra, telefone curto e UF de 3 letras', () => {
    expect(updateProfileSchema.safeParse({ ...valid, zipCode: '0100100a' }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ ...valid, phone: '11999' }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ ...valid, state: 'SPX' }).success).toBe(false);
  });
});
