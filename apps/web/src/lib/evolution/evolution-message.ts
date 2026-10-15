// ─── Parsers puros dos eventos da Evolution API (webhook Baileys) ──────────
// Sem prisma/next/server-only: importado pela rota do webhook e pelos
// unit tests. Contrato: `unknown` entra, tipo interno sai — parsing 100%
// defensivo, payload do provedor NUNCA é confiável. Nenhum parser lança:
// malformado/inválido vira null e o caller decide (ack 200 sem processar).

/**
 * JID do remetente na mensagem: aceito SOMENTE conversa direta
 * (formato `<dígitos>@s.whatsapp.net`). Grupos (@g.us), listas de
 * transmissão (@broadcast) e o número de status oficial (@newsletter,
 * status@broadcast) são descartados — o fluxo de atendimento só trata 1:1.
 */
const DM_JID_RE = /^\d+@s\.whatsapp\.net$/;

export type EvolutionInboundMessage = {
  /** Id da mensagem na Evolution (messageId → dedup/idempotência). */
  messageId: string;
  /** Número E.164 do remetente, sem + (ex.: "5511999990000"). */
  from: string;
  /** Nome exibido no WhatsApp do remetente (pushName) — pode ser vazio. */
  senderName: string;
  /** Texto da mensagem (conversation ou extendedTextMessage). */
  text: string;
  /** Unix ms do envio no WhatsApp — 0 se ausente (nunca inventamos data). */
  timestamp: number;
};

/**
 * Extrai o texto do conteúdo Baileys. Aceita `conversation` (texto puro)
 * e `extendedTextMessage.text` (formatação/links). Tudo o mais (mídia,
 * figurinha, reação, contato…) não é mensagem de texto → null.
 */
function extractTextContent(content: unknown): string | null {
  if (typeof content !== 'object' || content === null) return null;
  const record = content as Record<string, unknown>;
  const conversation = record['conversation'];
  if (typeof conversation === 'string' && conversation.length > 0) return conversation;
  const extended = record['extendedTextMessage'];
  if (typeof extended === 'object' && extended !== null) {
    const text = (extended as Record<string, unknown>)['text'];
    if (typeof text === 'string' && text.length > 0) return text;
  }
  return null;
}

/**
 * Converte uma mensagem do evento MESSAGES_UPSERT em mensagem tratável.
 * null quando: payload malformado, mensagem do PRÓPRIO número (fromMe),
 * grupo/lista/status, sem texto, ou edição (message.update com message
 * original: sem `key` próprio de texto novo). O dedup de replays NÃO é
 * aqui — fica no recordWebhookEvent do caller.
 */
export function parseEvolutionMessage(payload: unknown): EvolutionInboundMessage | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const message = (payload as { message?: unknown }).message;
  if (typeof message !== 'object' || message === null) return null;

  const record = message as Record<string, unknown>;

  // fromMe: eco do que NÓS enviamos — descartado (self-originated). A
  // Evolution coloca o flag no topo do message OU dentro de key conforme
  // a versão do payload — os dois são checados (defensivo).
  if (record['fromMe'] === true) return null;

  const key = record['key'];
  if (typeof key !== 'object' || key === null) return null;
  const keyRecord = key as Record<string, unknown>;
  if (keyRecord['fromMe'] === true) return null;
  const remoteJid = keyRecord['remoteJid'];
  if (typeof remoteJid !== 'string' || !DM_JID_RE.test(remoteJid)) return null;

  const messageId = keyRecord['id'];
  if (typeof messageId !== 'string' || messageId.length === 0) return null;

  const text = extractTextContent(record['message']);
  if (text === null) return null;

  const from = remoteJid.slice(0, remoteJid.indexOf('@'));

  const pushName = record['pushName'];
  const senderName = typeof pushName === 'string' ? pushName : '';

  const rawTimestamp = record['messageTimestamp'];
  const timestamp =
    typeof rawTimestamp === 'number' && rawTimestamp > 0
      ? // Baileys emite em segundos (long); alguns forks em ms — normaliza.
        rawTimestamp < 1e12
        ? rawTimestamp * 1000
        : rawTimestamp
      : 0;

  return { messageId, from, senderName, text, timestamp };
}

/**
 * Estado do webhook CONNECTION_UPDATE no formato interno da conexão.
 * Mapeamento: `open` → CONNECTED (com remoteJid = número conectado),
 * `connecting`/`refactoring`/`pairing` → CONNECTING, `close`/`browserClose`
 * e afins → DISCONNECTED. null = estado irreconhecível (caller ignora).
 */
export type ParsedEvolutionConnection = {
  state: 'CONNECTED' | 'CONNECTING' | 'DISCONNECTED';
  /** Número E.164 sem + conectado — presente quando state=CONNECTED. */
  remoteJid: string | null;
};

export function parseEvolutionConnectionState(payload: unknown): ParsedEvolutionConnection | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const raw = record['state'];
  if (typeof raw !== 'string' || raw.length === 0) return null;

  const state = raw.toLowerCase();
  if (state === 'open') {
    // O número conectado vem em `data.remoteJid`/`instanceData.remoteJid`
    // conforme a versão — lido defensivamente, nunca inventamos o número.
    const data = record['data'];
    const instanceData = record['instanceData'];
    let jid: string | null = null;
    for (const source of [data, instanceData]) {
      if (typeof source === 'object' && source !== null) {
        const candidate = (source as Record<string, unknown>)['remoteJid'];
        if (typeof candidate === 'string' && DM_JID_RE.test(candidate)) {
          jid = candidate.slice(0, candidate.indexOf('@'));
          break;
        }
      }
    }
    return { state: 'CONNECTED', remoteJid: jid };
  }
  if (state === 'connecting' || state === 'pairing' || state === 'refactoring') {
    return { state: 'CONNECTING', remoteJid: null };
  }
  return { state: 'DISCONNECTED', remoteJid: null };
}

/**
 * Status de entrega do evento MESSAGES_UPDATE (espelho do webhook
 * `statuses` da Meta). Mapeamento: SERVER_ACK→SENT, DELIVERY_ACK→
 * DELIVERED, READ→READ, ERROR→FAILED; PENDING/CANCELED/PLAYED parcial
 * não mudam nada (null). A âncora é o MESMO key.id do envio — o caller
 * aplica com o prefixo da instância no externalId.
 */
export type EvolutionMessageUpdate = {
  messageId: string;
  status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
  /** Unix ms do evento — 0 se ausente. */
  timestamp: number;
};

const STATUS_MAP: Record<string, EvolutionMessageUpdate['status']> = {
  server_ack: 'SENT',
  delivery_ack: 'DELIVERED',
  read: 'READ',
  played: 'READ',
  error: 'FAILED',
};

export function parseEvolutionMessageUpdate(payload: unknown): EvolutionMessageUpdate | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const data = (payload as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) return null;
  const record = data as Record<string, unknown>;

  const messageStatus = record['messageStatus'];
  const status =
    typeof messageStatus === 'string' ? (STATUS_MAP[messageStatus.toLowerCase()] ?? null) : null;
  if (status === null) return null;

  const key = record['key'];
  const messageId = (key as { id?: unknown } | null | undefined)?.id;
  if (typeof messageId !== 'string' || messageId.length === 0) return null;

  const rawTimestamp = record['messageTimestamp'];
  const timestamp =
    typeof rawTimestamp === 'number' && rawTimestamp > 0
      ? rawTimestamp < 1e12
        ? rawTimestamp * 1000
        : rawTimestamp
      : 0;

  return { messageId, status, timestamp };
}

/**
 * QR do webhook QRCODE_UPDATED: `qrcode.base64` (imagem) + `qrcode.count`
 * (contador global do servidor, aumenta a cada novo QR). null se malformado
 * — o endpoint de polling continua sendo a fonte primária do QR.
 */
export type ParsedEvolutionQr = {
  /** Imagem PNG do QR em base64 (data URI montada no client). */
  base64: string;
  /** Contador do QR na Evolution (detecta QR novo sem comparar imagem). */
  count: number;
};

export function parseEvolutionQr(payload: unknown): ParsedEvolutionQr | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const qrcode = (payload as { qrcode?: unknown }).qrcode;
  if (typeof qrcode !== 'object' || qrcode === null) return null;
  const record = qrcode as Record<string, unknown>;
  const base64 = record['base64'];
  const count = record['count'];
  if (typeof base64 !== 'string' || base64.length === 0) return null;
  if (typeof count !== 'number') return null;
  return { base64, count };
}
