/**
 * Escapa uma célula de CSV (pt-BR, separador `;`). Módulo PURO (sem
 * server-only nem banco) para ser testável em unit tests — contacts.ts
 * importa daqui.
 *
 * Além das aspas, neutraliza INJEÇÃO DE FÓRMULA: valores de contato
 * (nome, e-mail, notas) que começam com `=`, `+`, `-`, `@`, TAB ou CR
 * viram fórmula no Excel/LibreOffice ao abrir o arquivo — o apóstrofo
 * inicial força o interpretador a tratar a célula como texto.
 */
export function escapeCsvCell(value: string | null): string {
  if (value === null || value === undefined) return '';
  const quoted = `"${value.replace(/"/g, '""')}"`;
  return /^[=+\-@\t\r]/.test(value) ? `'${quoted}` : quoted;
}
