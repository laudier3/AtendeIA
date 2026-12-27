import { NextResponse } from 'next/server';

import { prisma } from '@smartatende/database';

import { decryptSecret, verifyWhatsAppWebhookSignature } from '@/lib/whatsapp/crypto';
import {
  connectionExists,
  getWhatsAppWebhookConnection,
  healConnectionWabaIds,
  markWebhookVerified,
} from '@/lib/whatsapp/connection';
import {
  appendMessageAndTouch,
  getOrCreateOpenConversation,
  upsertContactByPhone,
} from '@/lib/whatsapp/conversation-core';
import { getWhatsAppMediaUrl } from '@/lib/whatsapp/graph';
import {
  extractInboundMessages,
  extractInboundStatuses,
  previewFromBody,
} from '@/lib/whatsapp/inbound-core';
import { enqueueWhatsAppReply, type WhatsAppReplyJobData } from '@/lib/whatsapp/reply-queue';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';
import { processWhatsAppReply } from '@/lib/whatsapp/reply-core';
import { applyMessageDeliveryStatuses } from '@/lib/whatsapp/status-core';
import { recordWebhookEvent } from '@/lib/webhook-events';

export const dynamic = 'force-dynamic';

/**
 * Webhook da WhatsApp Cloud API POR CONEXÃO (Fase 4). Sem sessão: a
 * credencial é o connectionId + verify token (GET) ou a assinatura HMAC
 * do App Secret (POST). Falha-fechada:
 * - GET hub.challenge: token errado → 403; marca a conexão como ACTIVE;
 * - POST: sem WHATSAPP_APP_SECRET → 503; assinatura inválida → 401;
 *   JSON inválido → 400; conexão inexistente → 404.
 * O POST transforma cada mensagem em Contact → Conversation → Message
 * INBOUND (externalId = id da Meta, P2002 = replay → skip), enfileira a
 * resposta da IA (`whatsapp-replies`; Redis fora → fallback síncrono) e
 * publica o evento de tempo real no canal Redis do tenant (só mensagem
 * NOVA — replay não publica).
 * Statuses de entrega/leitura (`value.statuses`) avançam o
 * Message.deliveryStatus de forma monotônica (replay conta 0) e, com
 * avanço, publicam evento tenant-wide (status-core não expõe as
 * conversas afetadas).
 * Erro de processamento NUNCA derruba o 200 — a Meta reenvia payloads
 * non-2xx e o erro ficaria invisível no painel; o log conta a história.
 */

export async function GET(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
): Promise<Response> {
  const { connectionId } = await params;
  const { searchParams } = new URL(request.url);

  const mode = searchParams.get('hub.mode');
  const verifyToken = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  if (mode !== 'subscribe') {
    return new Response('Modo de verificação inválido.', { status: 400 });
  }
  if (!verifyToken || !challenge) {
    return new Response('Parâmetros de verificação ausentes.', { status: 400 });
  }
  if (!(await connectionExists(connectionId))) {
    return new Response('Conexão não encontrada.', { status: 404 });
  }

  const verified = await markWebhookVerified(connectionId, verifyToken);
  if (!verified) {
    return new Response('Token de verificação inválido.', { status: 403 });
  }
  return new Response(challenge, {
    status: 200,
    headers: { 'Content-Type': 'text/plain' },
  });
}

/** P2002 = violação de unicidade (externalId da Meta já existe → replay). */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
): Promise<Response> {
  const { connectionId } = await params;

  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appSecret) {
    return NextResponse.json(
      { error: 'WHATSAPP_APP_SECRET não configurada no servidor.' },
      { status: 503 },
    );
  }

  // Corpo BRUTO antes de qualquer parse — a assinatura é sobre os bytes.
  const rawBody = await request.text();
  const signature = request.headers.get('x-hub-signature-256');
  if (!signature || !verifyWhatsAppWebhookSignature(rawBody, signature, appSecret)) {
    return NextResponse.json({ error: 'Assinatura do webhook inválida.' }, { status: 401 });
  }

  const connection = await getWhatsAppWebhookConnection(connectionId);
  if (!connection) {
    return NextResponse.json({ error: 'Conexão não encontrada.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Corpo do webhook não é JSON válido.' }, { status: 400 });
  }

  // Conexão ainda não verificada pela Meta: recebe, não processa nada.
  if (connection.status !== 'ACTIVE') {
    return NextResponse.json({ received: true, messages: 0, statuses: 0 });
  }

  // Auto-cura do businessAccountId (payload da Meta traz o WABA real em
  // entry[].id): conexões salvas com id errado deixavam campanhas mortas
  // na pré-validação de template. Falha nunca derruba o 200.
  try {
    const healed = await healConnectionWabaIds(body);
    if (healed > 0) {
      console.log(`[whatsapp] webhook corrigiu o businessAccountId de ${healed} conexão(ões)`);
    }
  } catch (error) {
    console.warn('[whatsapp] falha na auto-cura do businessAccountId:', error);
  }

  // Mensagens de TEXTO do phoneNumberId desta conexão (payloads de outras
  // conexões são descartados no parsing).
  const messages = extractInboundMessages(body, connection.phoneNumberId);
  let processed = 0;

  for (const message of messages) {
    try {
      // Contact → Conversation → Message INBOUND (externalId = id da Meta).
      const contact = await upsertContactByPhone(
        connection.tenantId,
        message.from,
        message.contactName,
      );
      const conversation = await getOrCreateOpenConversation(
        connection.tenantId,
        contact.id,
        connection.id,
      );

      let messageId: string;
      try {
        // Preserva AWAITING_HUMAN/HUMAN_ACTIVE na escrita: mensagem nova do
        // cliente em conversa aguardando humano (ou em atendimento humano)
        // NÃO "desliga" o estado no painel — a IA continua pausada/bloqueada.
        ({ messageId } = await appendMessageAndTouch({
          conversationId: conversation.id,
          direction: 'INBOUND',
          body: message.body,
          preview: previewFromBody(message.body),
          status:
            conversation.status === 'AWAITING_HUMAN' || conversation.status === 'HUMAN_ACTIVE'
              ? conversation.status
              : 'UNREAD',
          externalId: message.messageId,
        }));
      } catch (error) {
        // Replay/corrida da Meta: a linha já existe — nada a fazer.
        if (isUniqueViolation(error)) continue;
        throw error;
      }

      // Tipo + mídia (não-texto): persiste o tipo declarado e resolve a
      // URL do áudio/imagem via Graph (best-effort — falha deixa só o
      // rótulo amigável, nunca derruba o 200 do webhook).
      if (message.type !== 'text') {
        try {
          let mediaUrl: string | null = null;
          if (message.mediaId) {
            const row = await prisma.whatsAppConnection.findUnique({
              where: { id: connection.id },
              select: { accessTokenEncrypted: true },
            });
            if (row?.accessTokenEncrypted) {
              const token = decryptSecret(row.accessTokenEncrypted, process.env.AUTH_SECRET ?? '');
              if (token !== null) {
                mediaUrl = await getWhatsAppMediaUrl(message.mediaId, token, 5_000);
              }
            }
          }
          await prisma.message.update({
            where: { id: messageId },
            data: { messageType: message.type, ...(mediaUrl ? { mediaUrl } : {}) },
          });
        } catch (error) {
          console.warn('[whatsapp] falha ao resolver mídia da mensagem:', error);
        }
      }

      // Registro DEPOIS do processamento (contrato de webhook-events) —
      // replay já registrado não reprocessa nem reenfileira.
      if (!(await recordWebhookEvent('WHATSAPP', message.messageId))) continue;
      processed += 1;

      // Tempo real do painel: só mensagem NOVA publica (replay caiu no
      // continue acima). A linha já está no banco — o refetch a encontra.
      await publishConversationEvent({
        tenantId: connection.tenantId,
        conversationId: conversation.id,
        type: 'message',
      });

      // Não-texto (imagem/áudio): linha com placeholder, SEM resposta.
      if (!message.isText) continue;

      const job: WhatsAppReplyJobData = {
        connectionId,
        conversationId: conversation.id,
        inboundMessageId: messageId,
      };
      if (!(await enqueueWhatsAppReply(job))) {
        // Redis fora: resposta síncrona fire-and-forget (padrão EmailService).
        void processWhatsAppReply({ data: job }).catch((error) => {
          console.error('[whatsapp] fallback síncrono da resposta falhou:', error);
        });
      }
    } catch (error) {
      console.error('[whatsapp] falha ao processar mensagem do webhook:', error);
    }
  }

  // Statuses de entrega/leitura: avançam o deliveryStatus das Message
  // OUTBOUND deste tenant (monotônico; replay → 0). Nunca derruba o 200.
  const statuses = extractInboundStatuses(body, connection.phoneNumberId);
  let statusesApplied = 0;
  try {
    statusesApplied = await applyMessageDeliveryStatuses(connection.tenantId, statuses);
  } catch (error) {
    console.error('[whatsapp] falha ao aplicar status de entrega do webhook:', error);
  }
  if (statusesApplied > 0) {
    // Tenant-wide: o status-core não expõe quais conversas avançaram —
    // o evento sem conversationId atualiza qualquer conversa aberta.
    await publishConversationEvent({ tenantId: connection.tenantId, type: 'status' });
  }

  return NextResponse.json({ received: true, messages: processed, statuses: statusesApplied });
}
