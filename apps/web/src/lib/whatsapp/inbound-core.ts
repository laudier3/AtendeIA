// ─── Parsing puro do payload do webhook da Meta (Fase 4) ─────────
// Sem dependências (nem prisma, nem server-only): funções puras testáveis
// em unit. Extrai as mensagens de entrada de UM phone_number_id — mudanças
// de outras conexões são descartadas silenciosamente (a Meta pode mandar
// várias num mesmo POST). `statuses` (entregas/leituras) são tratados à
// parte por extractInboundStatuses — nunca viram mensagens.

export type InboundTextMessage = {
  /** Id da mensagem na Meta (wamid.*) — chave de idempotência. */
  messageId: string;
  /** wa_id do remetente (número com código do país, sem +). */
  from: string;
  /** Tipo declarado pela Meta (text, image, audio...). */
  type: string;
  /** Corpo real (text) ou placeholder honesto (demais tipos). */
  body: string;
  /** Id do mídia na Meta (audio.id/image.id) para resolver a URL. */
  mediaId: string | null;
  /** Nome de perfil do contato (fallback: o próprio wa_id). */
  contactName: string;
  isText: boolean;
};

/**
 * Placeholder honesto para tipos que a IA não consegue ler — a mensagem
 * ainda vira linha na conversa, mas não dispara resposta automática.
 */
/** Rótulo amigável por tipo de mensagem da Meta — o painel nunca mais
 * mostra "unsupported/audio": cada tipo vira linguagem de cliente (e o
 * áudio vira tocável quando a URL de mídia é resolvida). */
const FRIENDLY_TYPE_LABELS: Record<string, string> = {
  audio: 'Áudio',
  image: 'Foto',
  video: 'Vídeo',
  sticker: 'Figurinha',
  location: 'Localização',
  document: 'Documento',
  contact: 'Contato',
  interactive: 'Mensagem interativa',
  button: 'Mensagem com botões',
};

export function placeholderBodyForType(type: string): string {
  return FRIENDLY_TYPE_LABELS[type] ?? 'Mensagem';
}

/** Colapsa whitespace e trunca com '…' para o preview da conversa. */
export function previewFromBody(body: string, max = 120): string {
  const collapsed = body.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1).trimEnd()}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readContactName(value: Record<string, unknown>, from: string): string {
  const contacts = value['contacts'];
  if (!Array.isArray(contacts)) return from;
  for (const contact of contacts) {
    if (!isRecord(contact) || contact['wa_id'] !== from) continue;
    const profile = contact['profile'];
    const name = isRecord(profile) ? profile['name'] : undefined;
    if (typeof name === 'string' && name.trim().length > 0) return name;
  }
  return from;
}

/**
 * Par WABA → phone_number_id de um payload da Cloud API. `entry[].id` É o
 * id real da conta WhatsApp Business (a Meta manda em todo payload) —
 * usado pela auto-cura: conexões salvas com businessAccountId errado são
 * corrigidas com o valor que a própria Meta informa (causa real de
 * campanhas mortas em produção — FALHA_INTERNA por WABA id inválido).
 */
export type WabaPhonePair = {
  wabaId: string;
  phoneNumberId: string;
};

const META_ID_PATTERN = /^\d{8,64}$/;

/**
 * Todos os pares (entry.id, value.metadata.phone_number_id) do payload,
 * com guarda de formato numérico da Meta. Malformado → [] (nunca lança).
 */
export function extractWabaPhonePairs(body: unknown): WabaPhonePair[] {
  if (!isRecord(body)) return [];
  const entry = body['entry'];
  if (!Array.isArray(entry)) return [];

  const pairs: WabaPhonePair[] = [];
  for (const entryItem of entry) {
    if (!isRecord(entryItem)) continue;
    const wabaId = entryItem['id'];
    if (typeof wabaId !== 'string' || !META_ID_PATTERN.test(wabaId)) continue;
    const changes = entryItem['changes'];
    if (!Array.isArray(changes)) continue;

    for (const change of changes) {
      if (!isRecord(change)) continue;
      const value = change['value'];
      if (!isRecord(value)) continue;
      const metadata = value['metadata'];
      if (!isRecord(metadata)) continue;
      const phoneNumberId = metadata['phone_number_id'];
      if (typeof phoneNumberId !== 'string' || !META_ID_PATTERN.test(phoneNumberId)) continue;
      pairs.push({ wabaId, phoneNumberId });
    }
  }
  return pairs;
}

/**
 * Evento do webhook compartilhado (Fase 9): mensagens agrupadas pelo
 * `phone_number_id` do `value.metadata` — a Meta entrega eventos de VÁRIOS
 * números/WABAs do app num mesmo POST e cada número pertence a um tenant.
 */
export type InboundEvent = {
  phoneNumberId: string;
  messages: InboundTextMessage[];
};

/**
 * Todos os `value`s de um payload da Cloud API com seu `phone_number_id`
 * do metadata — base compartilhada pelos extractors de mensagens e de
 * statuses (mesmo filtro, mesmos guardas).
 */
function inboundValues(
  body: unknown,
): Array<{ phoneNumberId: string; value: Record<string, unknown> }> {
  if (!isRecord(body)) return [];
  const entry = body['entry'];
  if (!Array.isArray(entry)) return [];

  const values: Array<{ phoneNumberId: string; value: Record<string, unknown> }> = [];
  for (const entryItem of entry) {
    if (!isRecord(entryItem)) continue;
    const changes = entryItem['changes'];
    if (!Array.isArray(changes)) continue;

    for (const change of changes) {
      if (!isRecord(change)) continue;
      const value = change['value'];
      if (!isRecord(value)) continue;

      const metadata = value['metadata'];
      if (!isRecord(metadata)) continue;
      const phoneNumberId = metadata['phone_number_id'];
      if (typeof phoneNumberId !== 'string' || phoneNumberId.length === 0) continue;

      values.push({ phoneNumberId, value });
    }
  }
  return values;
}

/**
 * Todos os eventos de mensagem de um payload da Cloud API, agrupados por
 * `phone_number_id`. Payload malformado → [] (nunca lança): o webhook
 * responde 200 e a Meta para de reenviar.
 */
export function extractInboundEvents(body: unknown): InboundEvent[] {
  const events: InboundEvent[] = [];
  for (const { phoneNumberId, value } of inboundValues(body)) {
    const rawMessages = value['messages'];
    if (!Array.isArray(rawMessages)) continue;

    const messages: InboundTextMessage[] = [];
    for (const message of rawMessages) {
      if (!isRecord(message)) continue;
      const id = message['id'];
      const from = message['from'];
      const type = message['type'];
      if (typeof id !== 'string' || id.length === 0) continue;
      if (typeof from !== 'string' || from.length === 0) continue;
      if (typeof type !== 'string' || type.length === 0) continue;

      const isText = type === 'text';
      let content: string;
      let mediaId: string | null = null;
      if (isText) {
        const text = message['text'];
        const textBody = isRecord(text) ? text['body'] : undefined;
        content = typeof textBody === 'string' ? textBody : '';
      } else {
        content = placeholderBodyForType(type);
        // Mídia (áudio/imagem/vídeo): guarda o id da Meta para resolver a
        // URL (o painel toca o áudio quando a resolução funciona).
        const media = message['audio'] ?? message['image'] ?? message['video'];
        const mediaIdRaw = isRecord(media) ? media['id'] : undefined;
        mediaId = typeof mediaIdRaw === 'string' ? mediaIdRaw : null;
      }

      messages.push({
        messageId: id,
        from,
        type,
        body: content,
        mediaId,
        contactName: readContactName(value, from),
        isText,
      });
    }
    if (messages.length > 0) events.push({ phoneNumberId, messages });
  }
  return events;
}

/**
 * Mensagens de texto de um payload da Cloud API restritas à conexão
 * dona do `phoneNumberId`. Payload malformado → [] (nunca lança).
 */
export function extractInboundMessages(body: unknown, phoneNumberId: string): InboundTextMessage[] {
  return extractInboundEvents(body)
    .filter((event) => event.phoneNumberId === phoneNumberId)
    .flatMap((event) => event.messages);
}

const KNOWN_DELIVERY_STATUSES = ['sent', 'delivered', 'read', 'failed'] as const;

/** Status de entrega/leitura de UMA mensagem OUTBOUND (webhook `statuses`). */
export type InboundDeliveryStatus = {
  /** Id da mensagem na Meta (wamid.*) — ancora na Message.externalId. */
  messageId: string;
  status: (typeof KNOWN_DELIVERY_STATUSES)[number];
  /** Unix em segundos da Meta (fallback 0 se ausente/inválido). */
  timestamp: number;
};

/**
 * Statuses de entrega de um payload da Cloud API restritos à conexão dona
 * do `phoneNumberId`. Entradas desconhecidas/malformadas são puladas;
 * nunca lança (mesmo contrato dos extractors de mensagem).
 */
export function extractInboundStatuses(
  body: unknown,
  phoneNumberId: string,
): InboundDeliveryStatus[] {
  const statuses: InboundDeliveryStatus[] = [];
  for (const { phoneNumberId: valuePhoneNumberId, value } of inboundValues(body)) {
    if (valuePhoneNumberId !== phoneNumberId) continue;

    const rawStatuses = value['statuses'];
    if (!Array.isArray(rawStatuses)) continue;

    for (const item of rawStatuses) {
      if (!isRecord(item)) continue;
      const id = item['id'];
      const status = item['status'];
      if (typeof id !== 'string' || id.length === 0) continue;
      if (
        typeof status !== 'string' ||
        !(KNOWN_DELIVERY_STATUSES as readonly string[]).includes(status)
      )
        continue;

      const rawTimestamp = item['timestamp'];
      // A Meta manda unix em STRING ("1700000001"); aceita número também.
      const timestamp =
        (typeof rawTimestamp === 'string' || typeof rawTimestamp === 'number') &&
        Number.isFinite(Number(rawTimestamp))
          ? Number(rawTimestamp)
          : 0;

      statuses.push({
        messageId: id,
        status: status as InboundDeliveryStatus['status'],
        timestamp,
      });
    }
  }
  return statuses;
}
