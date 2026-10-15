import { NextResponse } from 'next/server';

import { prisma } from '@smartatende/database';
import { humanReplySchema, uuidSchema } from '@smartatende/validation';

import { getConversationMessagesWithStatus } from '@/lib/analytics';
import { getCurrentUser } from '@/lib/auth';
import { evolutionSendText, EvolutionApiError } from '@/lib/evolution/evolution-client';
import { evolutionConfig } from '@/lib/evolution/evolution-instance';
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
 * Envio de mensagem pelo HUMANO no painel. A resposta sai da MESMA
 * conexão por onde o cliente escreveu (Conversation.connectionId — cada
 * número do WhatsApp tem a sua própria lista de destinatários permitidos
 * na Meta; outro número dá #131030) e, em #131030, cai para as demais
 * ACTIVE do tenant (0 conexões → erro amigável 409). Ordem de segurança:
 * o Graph é chamado ANTES de persistir — falha do envio (502) não grava
 * nada. A persistência usa status HUMAN_ACTIVE + lastHumanMessageAt:
 * a resposta humana BLOQUEIA a IA por 60 minutos (spec §15/§16) — a IA
 * só reassume por keyword do cliente, pelo botão do painel ou quando a
 * janela expira. Sem gate de assinatura — envio manual não é custo de LLM.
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
  // do contato — o envio manual também reativa conversa RESOLVED (entra
  // como HUMAN_ACTIVE: a IA fica bloqueada 60 min, spec §15/§16).
  const conversation = await prisma.conversation.findFirst({
    where: { id, tenantId: user.tenant.id, deletedAt: null },
    select: { connectionId: true, evolutionInstanceId: true, contact: { select: { phone: true } } },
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

  // Canal por onde o cliente escreveu por último (regra "última escrita
  // vence" de conversation-core): Evolution → instância CONNECTED; Meta →
  // connectionId. O fallback são os demais canais ACTIVE do tenant.
  const evolutionChannel = conversation.evolutionInstanceId
    ? await prisma.evolutionInstance.findFirst({
        where: {
          id: conversation.evolutionInstanceId,
          tenantId: user.tenant.id,
          state: 'CONNECTED',
        },
        select: { id: true, instanceName: true },
      })
    : null;

  type HumanSendCandidate =
    | { kind: 'meta'; phoneNumberId: string; accessTokenEncrypted: string }
    | { kind: 'evolution'; instanceId: string; instanceName: string };

  // Conexões candidatas ao envio, na ordem: o MESMO canal por onde o
  // cliente escreveu (cada número do WhatsApp tem a sua própria lista de
  // destinatários permitidos — outro número responde #131030 na Meta) e
  // depois os demais ACTIVE do tenant (mais antigos primeiro). Conversas
  // antigas sem canal usam a ordem antiga (ACTIVE mais antiga).
  const metaCandidates: HumanSendCandidate[] = (
    conversation.connectionId
      ? [
          await prisma.whatsAppConnection.findFirst({
            where: { id: conversation.connectionId, tenantId: user.tenant.id, status: 'ACTIVE' },
            select: { phoneNumberId: true, accessTokenEncrypted: true },
          }),
          ...(await prisma.whatsAppConnection.findMany({
            where: {
              tenantId: user.tenant.id,
              status: 'ACTIVE',
              id: { not: conversation.connectionId },
            },
            orderBy: { createdAt: 'asc' },
            select: { phoneNumberId: true, accessTokenEncrypted: true },
          })),
        ]
      : await prisma.whatsAppConnection.findMany({
          where: { tenantId: user.tenant.id, status: 'ACTIVE' },
          orderBy: { createdAt: 'asc' },
          select: { phoneNumberId: true, accessTokenEncrypted: true },
        })
  )
    .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null)
    .map((candidate): HumanSendCandidate => ({
      kind: 'meta',
      phoneNumberId: candidate.phoneNumberId,
      accessTokenEncrypted: candidate.accessTokenEncrypted,
    }));

  const evolutionCandidates: HumanSendCandidate[] =
    evolutionChannel && evolutionConfig()
      ? [
          {
            kind: 'evolution',
            instanceId: evolutionChannel.id,
            instanceName: evolutionChannel.instanceName,
          },
        ]
      : [];

  // MESMO canal primeiro; o outro canal entra como fallback (mesma
  // política do #131030: outro número ativo tenta entregar).
  const candidates: HumanSendCandidate[] = conversation.evolutionInstanceId
    ? [...evolutionCandidates, ...metaCandidates]
    : [...metaCandidates, ...evolutionCandidates];

  if (candidates.length === 0) {
    return NextResponse.json(
      {
        error:
          'Nenhuma conexão do WhatsApp ativa neste painel. Conecte o WhatsApp em Integrações para responder.',
      },
      { status: 409 },
    );
  }

  const authSecret = process.env.AUTH_SECRET;
  const evolution = evolutionConfig();

  // Envio ANTES de persistir: se o canal falhar, nada é gravado (a
  // mensagem não "some" no feed sem ter sido entregue). Tenta os
  // candidatos na ordem: #131030 (telefone fora da lista de permitidos
  // DESTA conexão — a Meta restringe por número) e 404 da Evolution
  // (instância sumiu) pulam para o próximo; token inválido/indecifrável
  // idem; qualquer outro erro para a busca.
  let externalId: string | undefined;
  let friendlyMessage = 'Não foi possível enviar a mensagem agora. Tente novamente em instantes.';
  for (const candidate of candidates) {
    try {
      if (candidate.kind === 'evolution') {
        if (!evolution) continue;
        const payload = await evolutionSendText(evolution.baseUrl, evolution.apikey, {
          instanceName: candidate.instanceName,
          number: to,
          text: parsed.data.body,
        });
        const key = (payload as { key?: unknown }).key;
        const messageId = (key as { id?: unknown } | null | undefined)?.id;
        if (typeof messageId !== 'string' || messageId.length === 0) {
          throw new EvolutionApiError(502, 'Resposta de envio da Evolution sem id de mensagem.');
        }
        externalId = `ev:${candidate.instanceId}:${messageId}`;
        break;
      }

      const accessToken = authSecret
        ? decryptSecret(candidate.accessTokenEncrypted, authSecret)
        : null;
      if (!accessToken) {
        continue;
      }
      const sent = await sendWhatsAppTextMessage({
        accessToken,
        phoneNumberId: candidate.phoneNumberId,
        to,
        body: parsed.data.body,
      });
      externalId = sent.messageId;
      break;
    } catch (error) {
      console.error('[painel] falha ao enviar mensagem do humano:', error);
      if (error instanceof EvolutionApiError) {
        friendlyMessage = error.message;
        if (error.status === 404) continue;
      }
      if (error instanceof WhatsAppGraphApiError) {
        friendlyMessage = error.message;
        if (error.status === 400 && error.message.includes('#131030')) continue;
      }
      break;
    }
  }
  if (!externalId) {
    // Nenhum candidato funcionou: #131030 de todas as conexões → a
    // mensagem da Meta; token indecifrável/outro erro → a amigável.
    return NextResponse.json({ error: friendlyMessage }, { status: 502 });
  }

  try {
    await appendMessageAndTouch({
      conversationId: id,
      direction: 'OUTBOUND',
      body: parsed.data.body,
      preview: previewFromBody(parsed.data.body),
      // Resposta do humano BLOQUEIA a IA: HUMAN_ACTIVE + timestamp na MESMA
      // transação (regra dos 60 min no worker — spec §15/§16). Nova resposta
      // humana reseta o contador (timestamp sobrescrito).
      status: 'HUMAN_ACTIVE',
      lastHumanMessageAt: new Date(),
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
