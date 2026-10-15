import { NextResponse } from 'next/server';

import {
  applyEvolutionConnectionUpdate,
  applyEvolutionQrUpdate,
  getEvolutionInstanceForWebhook,
} from '@/lib/evolution/evolution-instance';
import {
  parseEvolutionConnectionState,
  parseEvolutionMessage,
  parseEvolutionMessageUpdate,
  parseEvolutionQr,
} from '@/lib/evolution/evolution-message';
import {
  appendMessageAndTouch,
  getOrCreateOpenConversation,
  upsertContactByPhone,
} from '@/lib/whatsapp/conversation-core';
import { previewFromBody } from '@/lib/whatsapp/inbound-core';
import { processWhatsAppReply } from '@/lib/whatsapp/reply-core';
import { enqueueWhatsAppReply, type WhatsAppReplyJobData } from '@/lib/whatsapp/reply-queue';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';
import { applyMessageDeliveryStatuses } from '@/lib/whatsapp/status-core';
import { recordWebhookEvent } from '@/lib/webhook-events';

export const dynamic = 'force-dynamic';

/**
 * Webhook da Evolution API (WhatsApp via QR — canal alternativo à Meta).
 * Sem sessão: a credencial é o segredo POR INSTÂNCIA enviado pela
 * Evolution no header `X-Smartatende-Webhook-Secret` (configurado na
 * criação da instância), comparado por SHA-256 — mesmo espírito do
 * verify token da Meta. Falha-fechada:
 * - segredo ausente/inválido → 401; instância do segredo ≠ instância da
 *   URL → 404; JSON inválido → 400.
 * Eventos por tipo (payload.event — 2.2.x em CAIXA ALTA, 2.3.7 em caixa
 * baixa pontuada; o match normaliza os dois):
 * - CONNECTION_UPDATE / connection.update → espelha o estado real do
 *   WhatsApp Web (open/connecting/close) na instância — conectou = limpa o QR;
 * - QRCODE_UPDATED / qrcode.updated → grava o QR novo ENCRIPTADO (count
 *   maior, ou dedup pela imagem quando o provedor não manda count);
 * - MESSAGES_UPSERT → Contact → Conversation → Message INBOUND (mesmo
 *   pipeline de atendimento da Meta: a IA responde pelo MESMO canal) —
 *   externalId = `ev:<instância>:<id>` (ids Baileys não são únicos entre
 *   números diferentes); replay/fora de ordem caem no P2002 + WebhookEvent;
 * - MESSAGES_UPDATE → status de entrega/leitura do OUTBOUND (monotônico,
 *   âncora no MESMO externalId do envio).
 * Grupos (@g.us), listas, o número de status e mensagens do PRÓPRIO
 * número (fromMe) são descartados no parser. Erro de processamento NUNCA
 * derruba o 200 — a Evolution reenvia payloads non-2xx e o erro ficaria
 * invisível; o log conta a história. Nunca logar corpo de mensagem, QR
 * ou segredo (os parsers já descartam o que não é texto).
 */

/** P2002 = violação de unicidade (externalId já existe → replay). */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/** externalId escopado por instância (ids Baileys colidem entre números). */
function scopedMessageId(instanceId: string, providerMessageId: string): string {
  return `ev:${instanceId}:${providerMessageId}`;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ instanceName: string }> },
): Promise<Response> {
  const { instanceName } = await params;

  const secret = request.headers.get('x-smartatende-webhook-secret');
  const instance = await getEvolutionInstanceForWebhook(secret);
  if (!instance) {
    return NextResponse.json({ error: 'Segredo do webhook inválido.' }, { status: 401 });
  }
  // O segredo autentica UMA instância — payload para outra instância na
  // URL não existe (defesa contra config errada na Evolution).
  if (instance.instanceName !== instanceName) {
    return NextResponse.json({ error: 'Instância não encontrada.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = JSON.parse(await request.text());
  } catch {
    return NextResponse.json({ error: 'Corpo do webhook não é JSON válido.' }, { status: 400 });
  }

  const rawEvent =
    typeof body === 'object' && body !== null ? (body as { event?: unknown }).event : null;
  // 2.2.x manda CONNECTION_UPDATE/QRCODE_UPDATED; a 2.3.7 manda os MESMOS
  // eventos em caixa baixa pontuada (connection.update, qrcode.updated…).
  // Compara normalizado (minúsculo, sem separadores): as duas formas casam.
  const event = typeof rawEvent === 'string' ? rawEvent.replace(/[._-]/g, '').toLowerCase() : null;

  if (event === 'connectionupdate') {
    const parsed = parseEvolutionConnectionState(body);
    if (parsed) {
      try {
        await applyEvolutionConnectionUpdate(instance.id, parsed);
      } catch (error) {
        console.error('[evolution] falha ao aplicar estado da conexão:', error);
      }
    }
    return NextResponse.json({ received: true });
  }

  if (event === 'qrcodeupdated') {
    const parsed = parseEvolutionQr(body);
    if (parsed) {
      try {
        await applyEvolutionQrUpdate(instance.id, parsed);
      } catch (error) {
        console.error('[evolution] falha ao gravar QR do webhook:', error);
      }
    }
    return NextResponse.json({ received: true });
  }

  if (event === 'messagesupsert') {
    const parsed = parseEvolutionMessage(body);
    // Grupos/mídia/fromMe/malformado → ack sem processar.
    if (!parsed) return NextResponse.json({ received: true, messages: 0 });

    try {
      // Instância não conectada no nosso controle: não processa (corrida
      // com disconnect — o cliente reconecta e a Evolution reenvia).
      if (instance.state !== 'CONNECTED') {
        return NextResponse.json({ received: true, messages: 0 });
      }

      // Contact → Conversation → Message INBOUND (externalId escopado).
      const contact = await upsertContactByPhone(instance.tenantId, parsed.from, parsed.senderName);
      const conversation = await getOrCreateOpenConversation(
        instance.tenantId,
        contact.id,
        undefined,
        instance.id,
      );

      let messageId: string;
      try {
        // Preserva AWAITING_HUMAN/HUMAN_ACTIVE na escrita: mensagem nova do
        // cliente em conversa aguardando humano (ou em atendimento humano)
        // NÃO "desliga" o estado no painel — a IA continua pausada/bloqueada.
        ({ messageId } = await appendMessageAndTouch({
          conversationId: conversation.id,
          direction: 'INBOUND',
          body: parsed.text,
          preview: previewFromBody(parsed.text),
          status:
            conversation.status === 'AWAITING_HUMAN' || conversation.status === 'HUMAN_ACTIVE'
              ? conversation.status
              : 'UNREAD',
          externalId: scopedMessageId(instance.id, parsed.messageId),
        }));
      } catch (error) {
        // Replay/corrida da Evolution: a linha já existe — nada a fazer.
        if (isUniqueViolation(error)) {
          return NextResponse.json({ received: true, messages: 0 });
        }
        throw error;
      }

      // Registro DEPOIS do processamento (contrato de webhook-events) —
      // replay já registrado não reprocessa nem reenfileira.
      if (!(await recordWebhookEvent('EVOLUTION', `${instance.id}:${parsed.messageId}`))) {
        return NextResponse.json({ received: true, messages: 0 });
      }

      // Tempo real do painel: só mensagem NOVA publica.
      await publishConversationEvent({
        tenantId: instance.tenantId,
        conversationId: conversation.id,
        type: 'message',
      });

      // MESMA fila de respostas da Meta (provider adapter resolve o canal):
      // Redis fora → fallback síncrono fire-and-forget.
      const job: WhatsAppReplyJobData = {
        evolutionInstanceId: instance.id,
        conversationId: conversation.id,
        inboundMessageId: messageId,
      };
      if (!(await enqueueWhatsAppReply(job))) {
        void processWhatsAppReply({ data: job }).catch((error) => {
          console.error('[evolution] fallback síncrono da resposta falhou:', error);
        });
      }

      return NextResponse.json({ received: true, messages: 1 });
    } catch (error) {
      console.error('[evolution] falha ao processar mensagem do webhook:', error);
      return NextResponse.json({ received: true, messages: 0 });
    }
  }

  if (event === 'messagesupdate') {
    const parsed = parseEvolutionMessageUpdate(body);
    if (!parsed) return NextResponse.json({ received: true, statuses: 0 });

    // Mesma semântica do webhook `statuses` da Meta: monotônico, âncora
    // no externalId do OUTBOUND (replay conta 0). timestamp em SEGUNDOS
    // (contrato do status-core).
    let statusesApplied = 0;
    try {
      statusesApplied = await applyMessageDeliveryStatuses(instance.tenantId, [
        {
          messageId: scopedMessageId(instance.id, parsed.messageId),
          status: parsed.status.toLowerCase() as 'sent' | 'delivered' | 'read' | 'failed',
          timestamp: parsed.timestamp > 0 ? Math.floor(parsed.timestamp / 1000) : 0,
        },
      ]);
    } catch (error) {
      console.error('[evolution] falha ao aplicar status de entrega do webhook:', error);
    }
    if (statusesApplied > 0) {
      await publishConversationEvent({ tenantId: instance.tenantId, type: 'status' });
    }
    return NextResponse.json({ received: true, statuses: statusesApplied });
  }

  // Eventos de sistema/desconhecidos (ex.: eventos de grupo já filtrados
  // acima, CALL, PRESENCE_UPDATE…): ack silencioso.
  return NextResponse.json({ received: true });
}
