/**
 * Helpers puros de data/hora da agenda — SEM import de prisma/Redis/Next.
 * Componentes CLIENTE importam daqui: trazer valor de scheduling-core
 * arrastaria o prisma e o pub/sub pro bundle do navegador (e quebra a
 * compilação client do Turbopack). scheduling-core re-exporta para o
 * código servidor não mudar.
 */

/** Minutos desde a meia-noite → 'HH:MM'. */
export function minutesToTimeLabel(minutes: number): string {
  const hour = Math.floor(minutes / 60)
    .toString()
    .padStart(2, '0');
  const minute = (minutes % 60).toString().padStart(2, '0');
  return `${hour}:${minute}`;
}

/** 'YYYY-MM-DD' → 'dd/mm/aaaa' para exibição. */
export function formatBrazilDate(dateStr: string): string {
  const [year, month, day] = dateStr.split('-');
  return `${day}/${month}/${year}`;
}
