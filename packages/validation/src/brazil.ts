/**
 * Validação e máscaras brasileiras (CPF/CNPJ/CEP/telefone) — puras, sem
 * dependências. A regra do projeto: o BANCO guarda SÓ os dígitos; a
 * máscara existe apenas na apresentação (input do perfil).
 *
 * CPF/CNPJ com validação matemática REAL (dígitos verificadores) —
 * nunca apenas contagem de caracteres (111.111.111-11 é inválido).
 */

/** Remove tudo que não é dígito. */
export function onlyDigits(value: string): string {
  return value.replace(/\D/g, '');
}

/**
 * Aplica a máscara `pattern` aos dígitos disponíveis (máscara parcial
 * enquanto digita: "111.4" para "1114"). Caracteres do padrão fora dos
 * `#` são colados somente quando o dígito anterior existir.
 */
export function maskDigits(value: string, pattern: string): string {
  const digits = onlyDigits(value);
  let result = '';
  let index = 0;
  for (const char of pattern) {
    if (index >= digits.length) break;
    if (char === '#') {
      result += digits[index];
      index += 1;
    } else {
      result += char;
    }
  }
  return result;
}

/** Máscara de CPF: 000.000.000-00. */
export function maskCpf(value: string): string {
  return maskDigits(value, '###.###.###-##');
}

/** Máscara de CNPJ: 00.000.000/0000-00. */
export function maskCnpj(value: string): string {
  return maskDigits(value, '##.###.###/####-##');
}

/** Máscara automática: 11 dígitos → CPF, 14 → CNPJ, demais → só dígitos. */
export function maskCpfOrCnpj(value: string): string {
  const digits = onlyDigits(value);
  if (digits.length <= 11) return maskCpf(digits);
  return maskCnpj(digits);
}

/** Máscara de CEP: 00000-000. */
export function maskCep(value: string): string {
  return maskDigits(value, '#####-###');
}

/**
 * Máscara de telefone brasileiro: (11) 99999-9999 (celular, 11 dígitos)
 * ou (11) 9999-9999 (fixo, 10). DDI não é suportado de propósito.
 */
export function maskBrPhone(value: string): string {
  const digits = onlyDigits(value).slice(0, 11);
  if (digits.length > 10) return maskDigits(digits, '(##) #####-####');
  return maskDigits(digits, '(##) ####-####');
}

/** CPF: dígitos verificadores calculados sobre os 9 primeiros. */
function cpfCheckDigits(base: string): [number, number] {
  let first = 0;
  for (let i = 0; i < 9; i++) first += Number(base[i]) * (10 - i);
  first = ((first * 10) % 11) % 10;

  let second = 0;
  for (let i = 0; i < 9; i++) second += Number(base[i]) * (11 - i);
  second += first * 2;
  second = ((second * 10) % 11) % 10;

  return [first, second];
}

/** CNPJ: dígitos verificadores calculados sobre os 12 primeiros. */
function cnpjCheckDigits(base: string): [number, number] {
  const firstWeights = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const secondWeights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

  let first = 0;
  for (let i = 0; i < 12; i++) first += Number(base[i]) * firstWeights[i]!;
  first = first % 11 < 2 ? 0 : 11 - (first % 11);

  let second = 0;
  for (let i = 0; i < 12; i++) second += Number(base[i]) * secondWeights[i]!;
  second += first * secondWeights[12]!;
  second = second % 11 < 2 ? 0 : 11 - (second % 11);

  return [first, second];
}

/** Dígitos todos iguais (ex.: 111.111.111-11) — matematicamente inválido. */
function isAllSameDigit(digits: string): boolean {
  return digits.split('').every((char) => char === digits[0]);
}

/**
 * CPF válido: aceita string com ou sem máscara (dígitos são extraídos).
 * Validação matemática completa + rejeição de dígitos repetidos.
 */
export function isValidCpf(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length !== 11) return false;
  if (isAllSameDigit(digits)) return false;
  const base = digits.slice(0, 9);
  const [first, second] = cpfCheckDigits(base);
  return digits[9] === String(first) && digits[10] === String(second);
}

/** CNPJ válido (mesma política do CPF: matemática completa). */
export function isValidCnpj(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length !== 14) return false;
  if (isAllSameDigit(digits)) return false;
  const base = digits.slice(0, 12);
  const [first, second] = cnpjCheckDigits(base);
  return digits[12] === String(first) && digits[13] === String(second);
}

/** 11 dígitos → CPF, 14 → CNPJ; outro tamanho nunca é válido. */
export function isValidCpfOrCnpj(value: string): boolean {
  const digits = onlyDigits(value);
  if (digits.length === 11) return isValidCpf(digits);
  if (digits.length === 14) return isValidCnpj(digits);
  return false;
}

/** CEP válido: exatamente 8 dígitos (máscara tolerada na entrada). */
export function isValidCep(value: string): boolean {
  return /^\d{8}$/.test(onlyDigits(value));
}

/** Telefone brasileiro válido: 10 (fixo) ou 11 (celular) dígitos. */
export function isValidBrPhone(value: string): boolean {
  return /^\d{10,11}$/.test(onlyDigits(value));
}
