import { prisma } from '@smartatende/database';

/**
 * Pausa/retomada das conexões WhatsApp por assinatura (spec §13).
 * Cancelar a assinatura pausa a integração NA HORA — a conexão fica no
 * banco mas para de funcionar (o reply-core pula conexões não-ACTIVE e a
 * verificação do webhook não religa). Se o tenant voltar a ter plano, as
 * conexões pausadas religam sozinhas no estado anterior (verificadas →
 * ACTIVE; nunca verificadas → PENDING_VERIFICATION).
 *
 * Sem import de billing/whatsapp aqui: stripe.ts e admin-core chamam este
 * módulo e nenhum deles pode criar ciclo de import.
 */

/** Pausa todas as conexões ativas/pendentes do tenant. Retorna quantas pausou. */
export async function pauseTenantConnections(tenantId: string): Promise<number> {
  const result = await prisma.whatsAppConnection.updateMany({
    where: { tenantId, status: { in: ['ACTIVE', 'PENDING_VERIFICATION'] } },
    data: { status: 'PAUSED' },
  });
  return result.count;
}

/** Retoma as conexões pausadas do tenant no estado anterior. Retorna quantas retomou. */
export async function resumeTenantConnections(tenantId: string): Promise<number> {
  const [verified, unverified] = await Promise.all([
    // Conexões que já passaram pela verificação da Meta voltam direto a
    // funcionar (o token continua válido — nada a reconectar).
    prisma.whatsAppConnection.updateMany({
      where: { tenantId, status: 'PAUSED', webhookVerifiedAt: { not: null } },
      data: { status: 'ACTIVE' },
    }),
    // Nunca verificadas voltam ao estado inicial: a Meta precisa
    // responder o hub.challenge de novo.
    prisma.whatsAppConnection.updateMany({
      where: { tenantId, status: 'PAUSED', webhookVerifiedAt: null },
      data: { status: 'PENDING_VERIFICATION' },
    }),
  ]);
  return verified.count + unverified.count;
}
