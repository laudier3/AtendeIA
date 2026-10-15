// ─── Texto das campanhas de WhatsApp — Fase 9 ─────────────────────
// Builders puros (worker-safe, sem next/server-only): montam a mensagem
// da oferta dentro dos limites da Meta — caption de imagem = 1024,
// body de template = 4096. O mesmo texto alimenta o relatório
// (pré-visualização) e o envio, então o que o painel mostra é o que sai.

export type CampaignOffer = {
  /** Título do produto ou da página (snapshot da oferta escolhida). */
  title: string;
  /** Preço formatado ("R$ 249,90") ou null para páginas de empresa. */
  priceLabel: string | null;
  /** URL da oferta — a Meta gera o preview do link. */
  url: string;
};

export type CampaignMessageText = {
  /** Texto pronto para envio (caption ou corpo do template). */
  body: string;
  /** true quando algo foi cortado para caber no limite. */
  truncated: boolean;
};

/** Limite da Meta para caption de imagem. */
export const MAX_IMAGE_CAPTION = 1024;
/** Limite da Meta para o parâmetro de body de template. */
export const MAX_TEMPLATE_BODY = 4096;

/**
 * Corta sem partir um par surrogate no meio: um emoji de 4 bytes cortado
 * vira U+FFFD e a Meta rejeita o parâmetro. Se o corte cai entre o high e
 * o low surrogate, descarta o high — o emoji sai inteiro de cena.
 */
export function truncateSafe(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/**
 * Junta o texto base com o texto custom do usuário e corta para caber
 * no limite: primeiro o custom (o menos importante), só depois o base.
 * Sem base (campanha sem link), o corpo é só o custom — sem quebras
 * iniciais.
 */
function joinWithCustom(
  baseLines: string[],
  customText: string | null | undefined,
  cap: number,
): CampaignMessageText {
  const base = baseLines.join('\n');
  const custom = (customText ?? '').trim();
  const combined = base ? (custom ? `${base}\n\n${custom}` : base) : custom;
  if (combined.length <= cap) return { body: combined, truncated: false };
  if (!base) return { body: truncateSafe(custom, cap), truncated: true };

  const budget = cap - base.length - 2;
  const body =
    custom && budget > 0
      ? truncateSafe(`${base}\n\n${truncateSafe(custom, budget)}`, cap)
      : truncateSafe(base, cap);
  return { body, truncated: true };
}

/** Linhas da oferta (título + preço quando houver + link). */
function offerLines(offer: CampaignOffer): string[] {
  const lines = [`🔥 Oferta do dia: ${offer.title}`];
  if (offer.priceLabel) lines.push(`💰 ${offer.priceLabel}`);
  lines.push(`👉 ${offer.url}`);
  return lines;
}

/**
 * Caption da imagem do produto (envio `type image`): emoji de oferta,
 * preço e link — a Meta limita a 1024. Sem preço (página de empresa),
 * a linha 💰 é omitida. Offer null = campanha sem link (a caption nunca
 * é usada sem imagem, mas o builder degrada para o texto puro).
 */
export function buildOfferCaption(
  offer: CampaignOffer | null,
  customText?: string | null,
): CampaignMessageText {
  return joinWithCustom(offer ? offerLines(offer) : [], customText, MAX_IMAGE_CAPTION);
}

/**
 * Texto puro (envio `type text`, quando a oferta não tem imagem): o
 * título vira o texto e o link gera o preview da Meta no app. Offer
 * null = campanha sem link: sai só o texto custom do dono.
 */
export function buildCompanyPageText(
  offer: CampaignOffer | null,
  customText?: string | null,
): CampaignMessageText {
  return joinWithCustom(
    offer ? [offer.title, `👉 ${offer.url}`] : [],
    customText,
    MAX_TEMPLATE_BODY,
  );
}

/**
 * Corpo do parâmetro único {{1}} do template aprovado (envio
 * `type template`): mesmo formato da caption, mas com o limite maior
 * do body (4096) — o template em si já tem o cabeçalho na Meta. Offer
 * null = só o texto custom como parâmetro.
 */
export function buildTemplateBody(
  offer: CampaignOffer | null,
  customText?: string | null,
): CampaignMessageText {
  return joinWithCustom(offer ? offerLines(offer) : [], customText, MAX_TEMPLATE_BODY);
}
