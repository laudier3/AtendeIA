import 'server-only';

import { prisma } from '@smartatende/database';

/**
 * Idempotência de webhooks (Stripe e WhatsApp): registra o evento SEM
 * payload (LGPD: minimização — nunca persistir conteúdo de webhook) e diz
 * se é a 1ª vez (true) ou um replay (false). Stripe e Meta reenviam
 * eventos em non-2xx, então o registro é feito DEPOIS do processamento:
 * se o processamento falhar, nada foi registrado e o reenvio reprocessa
 * (as escritas são upserts idempotentes).
 */

export type WebhookSourceName = 'STRIPE' | 'WHATSAPP' | 'EVOLUTION';

/** Já recebido? (checagem de replay ANTES de processar). */
export async function webhookEventExists(
  source: WebhookSourceName,
  externalId: string,
): Promise<boolean> {
  const existing = await prisma.webhookEvent.findUnique({
    where: { source_externalId: { source, externalId } },
    select: { id: true },
  });
  return existing !== null;
}

export async function recordWebhookEvent(
  source: WebhookSourceName,
  externalId: string,
): Promise<boolean> {
  const existing = await prisma.webhookEvent.findUnique({
    where: { source_externalId: { source, externalId } },
    select: { id: true },
  });
  if (existing) return false;

  try {
    await prisma.webhookEvent.create({ data: { source, externalId } });
    return true;
  } catch {
    // Corrida: outro request registrou antes — replay, não é erro.
    return false;
  }
}
