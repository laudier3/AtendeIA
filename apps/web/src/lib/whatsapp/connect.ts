// ─── Conectar número do WhatsApp + webhook automático (Fase 9) ────
// server-only: orquestra o caminho compartilhado entre o formulário
// manual (Fase 7) e o OAuth "Entrar com Facebook": criar a conexão (gate
// de assinatura + limite do plano ficam DENTRO da transação em
// connection.ts — nunca confiar no frontend) e, quando as credenciais do
// app existem, configurar o webhook na Meta automaticamente. Falha do
// webhook é NÃO-FATAL: a conexão fica PENDING_VERIFICATION e o painel
// mostra o passo manual (URL + token com botão copiar).

import 'server-only';

import {
  createWhatsAppConnection,
  updateWhatsAppTokenExpiry,
  type CreatedWhatsAppConnection,
} from '@/lib/whatsapp/connection';
import { debugAccessToken } from '@/lib/whatsapp/graph';
import {
  appAccessToken,
  configureWebhookAutomatically,
  metaAppCredentials,
} from '@/lib/whatsapp/meta-app';

export type ConnectWhatsAppNumberInput = {
  tenantId: string;
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
  /** Nome/telefone amigáveis (descobertos no Graph) — opcionais. */
  displayName?: string;
  phone?: string;
  /** Tenta o webhook automático (checkbox no manual; sempre no OAuth). */
  autoSubscribe: boolean;
};

export type ConnectWhatsAppNumberResult = {
  connection: CreatedWhatsAppConnection;
  verifyToken: string;
  /** URL pública do webhook: {baseUrl}/api/webhooks/whatsapp/{id}. */
  webhookUrl: string;
  /** Mensagem sobre o webhook automático (sucesso, aviso ou null). */
  autoMessage: string | null;
};

function baseUrl(): string {
  return process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '';
}

export async function connectWhatsAppNumber(
  input: ConnectWhatsAppNumberInput,
): Promise<ConnectWhatsAppNumberResult> {
  const created = await createWhatsAppConnection(input);
  const webhookUrl = `${baseUrl()}/api/webhooks/whatsapp/${created.id}`;

  // Expiração do token (debug_token, Fase 9): o OAuth entrega token
  // long-lived (~60 dias) — gravar o expires_at real deixa o worker
  // pausar a IA e o painel pedir reconexão antes de quebrar silencioso.
  // Não-fatal: sem credenciais do app ou falha na Meta, o campo fica
  // null (desconhecido) e nada é inventado.
  const credentials = metaAppCredentials();
  if (credentials) {
    try {
      const debug = await debugAccessToken(input.accessToken, appAccessToken(credentials));
      if (debug.expiresAt !== null) {
        await updateWhatsAppTokenExpiry(created.id, new Date(debug.expiresAt));
      }
    } catch (error) {
      console.warn('[whatsapp] falha ao consultar expiração do token:', error);
    }
  }

  // Webhook automático: a Meta chama o GET do webhook e a conexão vira
  // ACTIVE sozinha. Falha é não-fatal — segue o passo manual.
  let autoMessage: string | null = null;
  if (input.autoSubscribe && metaAppCredentials() !== null) {
    try {
      await configureWebhookAutomatically({
        wabaId: created.businessAccountId,
        callbackUrl: webhookUrl,
        verifyToken: created.verifyToken,
      });
      autoMessage = 'O webhook foi configurado automaticamente — a Meta verifica em instantes.';
    } catch (error) {
      console.warn('[whatsapp] webhook automático falhou:', error);
      autoMessage = 'Não consegui configurar o webhook automaticamente — use o passo manual.';
    }
  }

  return { connection: created, verifyToken: created.verifyToken, webhookUrl, autoMessage };
}
