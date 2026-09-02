import { NextResponse } from 'next/server';

import { verifyWhatsAppWebhookSignature } from '@/lib/whatsapp/crypto';
import { connectionExists, markWebhookVerified } from '@/lib/whatsapp/connection';
import { recordWebhookEvent } from '@/lib/webhook-events';

export const dynamic = 'force-dynamic';

/**
 * Webhook da WhatsApp Cloud API POR CONEXÃO (Fase 4). Sem sessão: a
 * credencial é o connectionId + verify token (GET) ou a assinatura HMAC
 * do App Secret (POST). Falha-fechada:
 * - GET hub.challenge: token errado → 403; marca a conexão como ACTIVE;
 * - POST: sem WHATSAPP_APP_SECRET → 503; assinatura inválida → 401;
 *   conexão inexistente → 404; mensagens gravadas como eventos
 *   idempotentes SEM payload (LGPD). O processamento das mensagens
 *   (responder com a IA) chega na Fase 4 — aqui só validação + registro.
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

/** IDs de mensagem extraídos do corpo (tudo o mais é descartado — LGPD). */
function extractMessageIds(body: unknown): string[] {
  if (typeof body !== 'object' || body === null) return [];
  const root = body as { entry?: unknown };
  if (!Array.isArray(root.entry)) return [];

  const ids: string[] = [];
  for (const entry of root.entry) {
    const changes = (entry as { changes?: unknown }).changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as { value?: unknown }).value;
      const messages = (value as { messages?: unknown })?.messages;
      if (!Array.isArray(messages)) continue;
      for (const message of messages) {
        const id = (message as { id?: unknown }).id;
        if (typeof id === 'string' && id.length > 0) ids.push(id);
      }
    }
  }
  return ids;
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

  if (!(await connectionExists(connectionId))) {
    return NextResponse.json({ error: 'Conexão não encontrada.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Corpo do webhook não é JSON válido.' }, { status: 400 });
  }

  // Idempotência por ID de mensagem: reenvio da Meta não duplica nada.
  const messageIds = extractMessageIds(body);
  for (const messageId of messageIds) {
    await recordWebhookEvent('WHATSAPP', messageId);
  }

  return NextResponse.json({ received: true, messages: messageIds.length });
}
