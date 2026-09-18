// ─── Contador mensal de e-mails enviados (spec §35) ─────────────
// Contador próprio, sobrevive a qualquer poda de EmailLog. Incrementado
// SÓ quando o envio é confirmado (SENT). Sem server-only (worker).

import { prisma } from '@smartatende/database';

/** "YYYY-MM" no fuso local do servidor — chave do contador mensal. */
export function yearMonthOf(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export async function incrementEmailUsage(tenantId: string): Promise<void> {
  const yearMonth = yearMonthOf();
  await prisma.emailUsage.upsert({
    where: { tenantId_yearMonth: { tenantId, yearMonth } },
    update: { sentCount: { increment: 1 } },
    create: { tenantId, yearMonth, sentCount: 1 },
  });
}

/** Total de e-mails enviados pelo tenant no mês dado (default: mês atual). */
export async function getEmailUsage(tenantId: string, yearMonth?: string): Promise<number> {
  const row = await prisma.emailUsage.findUnique({
    where: {
      tenantId_yearMonth: { tenantId, yearMonth: yearMonth ?? yearMonthOf() },
    },
  });
  return row?.sentCount ?? 0;
}
