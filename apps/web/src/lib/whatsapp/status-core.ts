// ─── Status de entrega/leitura das mensagens OUTBOUND (webhook `statuses`) ──
// Sem server-only/next/*: importado pela rota do webhook. A Meta envia
// sent → delivered → read (ou failed) para cada wamid enviado; aplicamos de
// forma MONOTÔNICA: nunca rebaixa, FAILED é terminal. Idempotência natural
// — replay da Meta não muda nada (conta 0) — por isso NÃO passa por
// WebhookEvent (o id do status É o externalId da Message, colidiria no
// @@unique([source, externalId])).

import { prisma } from '@smartatende/database';
import type { InboundDeliveryStatus } from '@/lib/whatsapp/inbound-core';

/** Espelho do enum MessageDeliveryStatus (o pacote database não exporta tipos). */
export type DeliveryStatus = 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

/** Rank monotônico: só avança; FAILED absorve mas nunca sai de FAILED. */
const RANK: Record<DeliveryStatus, number> = {
  SENT: 1,
  DELIVERED: 2,
  READ: 3,
  FAILED: 4,
};

/**
 * A transição é válida? (função pura — unit). Regras:
 * - null (sem confirmação) aceita qualquer incoming;
 * - FAILED é terminal: nada se aplica sobre ele;
 * - nunca rebaixa (read → delivered = false);
 * - failed aplica sobre SENT/DELIVERED (e null), nunca sobre READ.
 */
export function canAdvanceStatus(
  current: DeliveryStatus | null,
  incoming: InboundDeliveryStatus['status'],
): boolean {
  const target: DeliveryStatus = incoming.toUpperCase() as DeliveryStatus;
  if (current === null) return true;
  if (current === 'READ') return false; // nada evolui read (nem failed: leitura já aconteceu)
  if (current === 'FAILED') return false; // terminal
  return RANK[target] > RANK[current];
}

/**
 * Aplica os statuses recebidos nas Message OUTBOUND do tenant (âncora =
 * externalId/wamid). Retorna o nº de linhas efetivamente avançadas — o
 * webhook reporta esse número no corpo 200 (replay → 0). Erros de banco
 * sobem e a rota loga (nunca derruba o 200 do webhook).
 */
export async function applyMessageDeliveryStatuses(
  tenantId: string,
  statuses: InboundDeliveryStatus[],
): Promise<number> {
  let applied = 0;

  for (const item of statuses) {
    const message = await prisma.message.findUnique({
      where: { externalId: item.messageId },
      select: {
        id: true,
        direction: true,
        deliveryStatus: true,
        deliveredAt: true,
        conversation: { select: { tenantId: true } },
      },
    });
    // Mensagem desconhecida, não-OUTBOUND, ou de outro tenant: fora do
    // escopo desta conexão (outro número do mesmo app Meta cai aqui).
    if (!message || message.direction !== 'OUTBOUND' || message.conversation.tenantId !== tenantId)
      continue;
    if (!canAdvanceStatus(message.deliveryStatus, item.status)) continue;

    const target = item.status.toUpperCase() as DeliveryStatus;
    const timestamp = item.timestamp > 0 ? new Date(item.timestamp * 1000) : null;
    const data: { deliveryStatus: DeliveryStatus; deliveredAt?: Date; readAt?: Date } = {
      deliveryStatus: target,
    };
    if (target === 'DELIVERED' && timestamp) data.deliveredAt = timestamp;
    if (target === 'READ' && timestamp) {
      data.readAt = timestamp;
      // read sem delivered anterior (Meta pode pular o evento): completa
      // com o valor pré-lido — corrida benigna, o where garante o estado.
      if (!message.deliveredAt) data.deliveredAt = timestamp;
    }

    // O where re-checa o estado EXATO no write (não um conjunto permitido):
    // dois webhooks concorrentes nunca se sobrescrevem em rebaixo — o que
    // chegar depois conta 0 e o replay da Meta eventualmente re-aplica.
    const updated = await prisma.message.updateMany({
      where: { id: message.id, deliveryStatus: message.deliveryStatus },
      data,
    });
    applied += updated.count;

    // `failed` da Meta também rebaixa o DESTINATÁRIO DA CAMPANHA (âncora
    // = CampaignRecipient.messageId, gravada no envio): o relatório deixa
    // de mostrar SENT para mensagem que a Meta não entregou (auditoria de
    // entrega real). Monotônico: só rebaixa quem ainda está SENT.
    if (updated.count > 0 && target === 'FAILED') {
      await prisma.campaignRecipient.updateMany({
        where: { messageId: item.messageId, status: 'SENT' },
        data: { status: 'FAILED', error: 'ENTREGA_FALHOU' },
      });
    }
  }

  return applied;
}
