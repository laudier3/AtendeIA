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
  const record = payload as Record<string, unknown>;
  const data = record['data'];
  const dataRecord =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;
  // 2.2.x: mensagem no topo do payload; 2.3.7 (messages.upsert): o evento
  // aninha sob `data` — às vezes `data` É a mensagem, às vezes a mensagem
  // vem em `data.message`. A âncora é o campo `key` (só a mensagem tem key
  // — o conteúdo de texto em `message` nunca tem).
  const candidates = [record['message'], dataRecord?.['message'], record['data']];
  const message = candidates.find(
    (candidate) => typeof candidate === 'object' && candidate !== null && 'key' in candidate,
  );
  if (typeof message !== 'object' || message === null) return null;

  const messageRecord = message as Record<string, unknown>;

  // fromMe: eco do que NÓS enviamos — descartado (self-originated). A
  // Evolution coloca o flag no topo do message OU dentro de key conforme
  // a versão do payload — os dois são checados (defensivo).
  if (messageRecord['fromMe'] === true) return null;

  const key = messageRecord['key'];
  if (typeof key !== 'object' || key === null) return null;
  const keyRecord = key as Record<string, unknown>;
  if (keyRecord['fromMe'] === true) return null;
  const remoteJid = keyRecord['remoteJid'];
  if (typeof remoteJid !== 'string' || !DM_JID_RE.test(remoteJid)) return null;

  const messageId = keyRecord['id'];
  if (typeof messageId !== 'string' || messageId.length === 0) return null;

  const text = extractTextContent(messageRecord['message']);
  if (text === null) return null;

  const from = remoteJid.slice(0, remoteJid.indexOf('@'));

  const pushName = messageRecord['pushName'];
  const senderName = typeof pushName === 'string' ? pushName : '';

  const rawTimestamp = messageRecord['messageTimestamp'];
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
  const data = record['data'];
  const dataRecord =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;
  // 2.3.7: `data.state` (connection.update); 2.2.x: `state` no topo.
  const raw = dataRecord?.['state'] ?? record['state'];
  if (typeof raw !== 'string' || raw.length === 0) return null;

  const state = raw.toLowerCase();
  if (state === 'open') {
    // O número conectado vem em `data.remoteJid`/`instanceData.remoteJid`
    // conforme a versão — lido defensivamente, nunca inventamos o número.
    const instanceData = record['instanceData'];
    let jid: string | null = null;
    for (const source of [dataRecord, instanceData]) {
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
 * Normaliza o base64 do QR do provedor: a Evolution 2.3.7 entrega a
 * imagem JÁ com o prefixo data URI (`data:image/png;base64,`), enquanto
 * o client monta o `src` esperando base64 CRU — o prefixo duplicado
 * deixa a imagem em branco. Aqui o valor é armazenado SEMPRE cru; o
 * client também tolera prefixo (defesa em profundidade, caso um valor
 * antigo ainda esteja gravado).
 */
export function normalizeQrBase64(base64: string): string {
  return base64.replace(/^data:image\/[a-z+.-]+;base64,/i, '');
}

/**
 * QR do webhook QRCODE_UPDATED (v2.2.x, aninhado em `qrcode`) ou do
 * evento `qrcode.updated` da 2.3.7 (aninhado em `data.qrcode` e SEM o
 * campo `count` — a 2.3.7 não o envia no webhook). `count` null sinaliza
 * ao service layer para deduplicar pela própria imagem. null se
 * malformado — o endpoint de polling continua sendo fonte primária do QR.
 */
export type ParsedEvolutionQr = {
  /** Imagem PNG do QR em base64 CRU (data URI montada no client). */
  base64: string;
  /** Contador do QR na Evolution (detecta QR novo sem comparar imagem)
   * — null quando o provedor não informa (webhook da 2.3.7). */
  count: number | null;
};

export function parseEvolutionQr(payload: unknown): ParsedEvolutionQr | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const data = record['data'];
  const dataRecord =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;
  // 2.2.x: qrcode no topo; 2.3.7: data.qrcode; /instance/connect:
  // base64+count NO TOPO do payload (sem wrapper). Os três são aceitos.
  const rawQrcode = record['qrcode'] ?? dataRecord?.['qrcode'];
  const qrcode =
    rawQrcode ??
    (typeof record['base64'] === 'string' && record['base64'].length > 0 ? record : null);
  if (typeof qrcode !== 'object' || qrcode === null) return null;
  const qrRecord = qrcode as Record<string, unknown>;
  const rawBase64 = qrRecord['base64'];
  if (typeof rawBase64 !== 'string' || rawBase64.length === 0) return null;
  const base64 = normalizeQrBase64(rawBase64);
  if (base64.length === 0) return null;
  const rawCount = qrRecord['count'];
  // 2.3.7 não envia count no webhook → null (dedup pela imagem no service).
  // Count PRESENTE porém de tipo errado (string etc.) = malformado → null.
  let count: number | null;
  if (rawCount === undefined || rawCount === null) {
    count = null;
  } else if (typeof rawCount === 'number' && Number.isFinite(rawCount)) {
    count = rawCount;
  } else {
    return null;
  }
  return { base64, count };
}
