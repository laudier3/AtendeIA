import { describe, expect, it } from 'vitest';
import { escapeCsvCell } from './contacts-csv';

/**
 * Injeção de fórmula no CSV exportado (Excel/LibreOffice executam células
 * que começam com = + - @ TAB CR): dados de contato controlados pelo lead
 * (nome, e-mail, notas) não podem virar fórmula quando o dono abre o
 * arquivo. O apóstrofo inicial força texto.
 */
describe('escapeCsvCell (anti-injeção de fórmula)', () => {
  it('neutraliza fórmula com =', () => {
    expect(escapeCsvCell('=HYPERLINK("http://evil","x")')).toBe(
      '\'"=HYPERLINK(""http://evil"",""x"")"',
    );
  });

  it('neutraliza +, - e @ no início', () => {
    expect(escapeCsvCell('+cmd')).toBe('\'"+cmd"');
    expect(escapeCsvCell('-2+3')).toBe('\'"-2+3"');
    expect(escapeCsvCell('@SUM(A1:A2)')).toBe('\'"@SUM(A1:A2)"');
  });

  it('neutraliza TAB e CR iniciais (variantes de injeção por colar)', () => {
    expect(escapeCsvCell('\t=1+1')).toBe('\'"\t=1+1"');
    expect(escapeCsvCell('\r=1+1')).toBe('\'"\r=1+1"');
  });

  it('não altera valores normais (só escapa aspas)', () => {
    expect(escapeCsvCell('Maria Silva')).toBe('"Maria Silva"');
    expect(escapeCsvCell('Maria "Malu" Silva')).toBe('"Maria ""Malu"" Silva"');
  });

  it('valores nulos/ausentes viram célula vazia', () => {
    expect(escapeCsvCell(null)).toBe('');
  });

  it('sinal de - no meio não é afetado', () => {
    expect(escapeCsvCell('Maria - Silva')).toBe('"Maria - Silva"');
  });
});
