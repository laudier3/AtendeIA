import { NextResponse } from 'next/server';

import { prisma } from '@smartatende/database';
import { humanReplySchema, uuidSchema } from '@smartatende/validation';

import { getConversationMessagesWithStatus } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { appendMessageAndTouch } from '@/lib/whatsapp/conversation-core';
import { decryptSecret } from '@/lib/whatsapp/crypto';
import { sendWhatsAppTextMessage, WhatsAppGraphApiError } from '@/lib/whatsapp/graph';
import { previewFromBody } from '@/lib/whatsapp/inbound-core';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';

export const dynamic = 'force-dynamic';

/**
 * Feed das mensagens de UMA conversa para o polling do painel (3s).
 *
 * Sem `cache()` de propósito: cada chamada lê o banco (frescor é o
 * requisito). 404 cobre IDOR (conversa de outro tenant) E conversa
 * deletada — o client usa o status para parar o poll e voltar à lista.
 * Mesma postura do sino (notifications): sessão validada ANTES da query,
 * cadência ditada pelo client, limit_req global do nginx protege.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Conversa inválida.' }, { status: 400 });
  }

  const messages = await getConversationMessagesWithStatus(user.tenant.id, id);
  if (messages === null) {
    return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });
  }
  return NextResponse.json({ messages });
}

/**
 * Envio de mensagem pelo HUMANO no painel. A Conversation não guarda
 * connectionId, então o envio usa a primeira conexão ACTIVE do tenant
 * (0 conexões → erro amigável). Ordem de segurança: o Graph é chamado
 * ANTES de persistir — falha do envio (502) não grava nada. A persistência
 * usa status OPEN: responder tira a conversa de AWAITING_HUMAN e reativa
 * a IA para as próximas mensagens do cliente. Sem gate de assinatura —
 * envio manual não é custo de LLM.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Conversa inválida.' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = humanReplySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Mensagem inválida.' }, { status: 400 });
  }

  // Conversa do MESMO tenant (anti-IDOR) e não deletada, com o telefone
  // do contato — o envio manual também reativa conversa RESOLVED (OPEN).
  const conversation = await prisma.conversation.findFirst({
    where: { id, tenantId: user.tenant.id, deletedAt: null },
    select: { contact: { select: { phone: true } } },
  });
  if (!conversation) {
    return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });
  }
  const to = conversation.contact.phone;
  if (!to) {
    return NextResponse.json(
      { error: 'Este contato não tem telefone para envio.' },
      { status: 400 },
    );
  }

  // Primeira conexão ACTIVE do tenant (o envio manual pode ir por
  // qualquer número conectado — a conversa não guarda a conexão).
  const connection = await prisma.whatsAppConnection.findFirst({
    where: { tenantId: user.tenant.id, status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
    select: { phoneNumberId: true, accessTokenEncrypted: true },
  });
  if (!connection) {
    return NextResponse.json(
      {
        error:
          'Nenhuma conexão do WhatsApp ativa neste painel. Conecte o WhatsApp em Integrações para responder.',
      },
      { status: 409 },
    );
  }

  const authSecret = process.env.AUTH_SECRET;
  const accessToken = authSecret
    ? decryptSecret(connection.accessTokenEncrypted, authSecret)
    : null;
  if (!accessToken) {
    return NextResponse.json(
      { error: 'Não foi possível enviar a mensagem agora. Tente novamente em instantes.' },
      { status: 502 },
    );
  }

  // Envio ANTES de persistir: se o Graph falhar, nada é gravado (a
  // mensagem não "some" no feed sem ter sido entregue).
  let externalId: string;
  try {
    const sent = await sendWhatsAppTextMessage({
      accessToken,
      phoneNumberId: connection.phoneNumberId,
      to,
      body: parsed.data.body,
    });
    externalId = sent.messageId;
  } catch (error) {
    console.error('[painel] falha ao enviar mensagem do humano:', error);
    const message =
      error instanceof WhatsAppGraphApiError
        ? error.message
        : 'Não foi possível enviar a mensagem agora. Tente novamente em instantes.';
    return NextResponse.json({ error: message }, { status: 502 });
  }

  try {
    await appendMessageAndTouch({
      conversationId: id,
      direction: 'OUTBOUND',
      body: parsed.data.body,
      preview: previewFromBody(parsed.data.body),
      status: 'OPEN',
      externalId,
    });
  } catch (error) {
    // Envio já aconteceu — falha de persistência NÃO invalida a entrega
    // (retry do client reenviaria a mensagem). O feed volta pelo polling.
    console.error('[painel] falha ao persistir mensagem enviada do humano:', error);
  }

  await publishConversationEvent({
    tenantId: user.tenant.id,
    conversationId: id,
    type: 'message',
  });

  try {
    await prisma.auditLog.create({
      data: {
        action: 'conversation.message_sent',
        userId: user.id,
        tenantId: user.tenant.id,
        metadata: { conversationId: id, direction: 'OUTBOUND' },
      },
    });
  } catch (error) {
    console.warn('[painel] falha ao auditar envio do humano:', error);
  }

  return NextResponse.json({ ok: true });
}
