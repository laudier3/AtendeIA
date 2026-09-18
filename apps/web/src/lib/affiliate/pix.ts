// Chave PIX do afiliado — lib PURA: validação, normalização e máscara em
// um lugar só (unit-testada). A chave VIVA nunca aparece em lista nem
// volta ao frontend depois de salva — só a máscara. A gravação encriptada
// fica no affiliate-core (encryptSecret de @/lib/whatsapp/crypto).

import { isValidBrPhone, isValidCnpj, isValidCpf, onlyDigits } from '@smartatende/validation';

export const PIX_KEY_TYPES = ['CPF', 'CNPJ', 'EMAIL', 'PHONE', 'RANDOM'] as const;
export type PixKeyType = (typeof PIX_KEY_TYPES)[number];

/** Digitos puros (CPF/CNPJ/telefone) ou texto normalizado (e-mail/UUID). */
export function normalizePixKey(type: PixKeyType, value: string): string {
  switch (type) {
    case 'CPF':
    case 'CNPJ':
    case 'PHONE':
      return onlyDigits(value);
    case 'EMAIL':
      return value.trim().toLowerCase();
    case 'RANDOM':
      return value.trim().toLowerCase();
  }
}

/** Erro amigável ou `null` se válida. Nunca confiar só no client. */
export function validatePixKey(type: PixKeyType, normalizedValue: string): string | null {
  switch (type) {
    case 'CPF':
      return isValidCpf(normalizedValue) ? null : 'CPF inválido.';
    case 'CNPJ':
      return isValidCnpj(normalizedValue) ? null : 'CNPJ inválido.';
    case 'EMAIL':
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizedValue) ? null : 'E-mail inválido.';
    case 'PHONE':
      return isValidBrPhone(normalizedValue)
        ? null
        : 'Telefone inválido — use DDD + número, só dígitos.';
    case 'RANDOM':
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(normalizedValue)
        ? null
        : 'Chave aleatória deve ser um UUID.';
  }
}

/**
 * Máscara para exibição (listas, painel, snapshot do saque). Nunca revela
 * a chave completa — o admin pode decriptar pontualmente em
 * /admin/affiliates (ação auditada) quando precisar pagar o PIX.
 */
export function maskPixKey(type: PixKeyType, normalizedValue: string): string {
  switch (type) {
    case 'CPF': {
      const d = onlyDigits(normalizedValue);
      return `***.***.***-${d.slice(-2)}`;
    }
    case 'CNPJ': {
      const d = onlyDigits(normalizedValue);
      return `**.***.***/****-${d.slice(-2)}`;
    }
    case 'EMAIL': {
      const [local, domain] = normalizedValue.split('@');
      return `${(local ?? '').slice(0, 2)}***@${domain ?? ''}`;
    }
    case 'PHONE': {
      const d = onlyDigits(normalizedValue);
      return `(**) *****-${d.slice(-2)}`;
    }
    case 'RANDOM':
      return `${normalizedValue.slice(0, 4)}***${normalizedValue.slice(-4)}`;
  }
}
