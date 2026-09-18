// ─── Memória determinística do cliente (Fase 6) ──────────────────
// Extração por regex das mensagens (nunca LLM), gravada em
// Contact.preferences (JSON). Mesma técnica do projeto de referência
// (ai/memory.ts), adaptada para UMA identidade por contato. Worker-safe.
// O JSON gravado é lido SEMPRE com parser defensivo: conteúdo originado
// do usuário é não-confiável (spec §33) — memória nunca derruba o turno.

import { prisma } from '@smartatende/database';

/** Shape estável de Contact.preferences. Campos opcionais; arrays sempre
 * normalizados (sem duplicatas, limitados). */
export type ContactPreferences = {
  /** Nome declarado pelo cliente (Contact.name guarda o perfil da Meta). */
  name?: string;
  sizes: string[];
  interests: string[];
  dislikes: string[];
  priceMin?: number;
  priceMax?: number;
  updatedAt?: string;
};

const MAX_SIZES = 10;
const MAX_INTERESTS = 20;
const MAX_DISLIKES = 10;
const MAX_ITEM_LENGTH = 40;

/** Trim + lowercase + sem acentos (NFD) — base de todos os matches. */
export function normalizeForMemory(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

// ── Extração ──────────────────────────────────────────────────────

/** "me chamo Ana Luiza", "meu nome é Ana", "sou a Ana" → "Ana Luiza".
 * Rodam no texto CRU (case/acenos preservados no nome capturado). */
const NAME_PATTERNS: readonly RegExp[] = [
  /(?:me chamo|meu nome (?:e|eh|é)|aqui (?:e|eh|é) (?:o|a)) ([\p{L}]{2,20}(?: [\p{L}]{2,20}){0,2})/iu,
  /sou (?:o|a) ([\p{L}]{2,20}(?: [\p{L}]{2,20}){0,2})/iu,
];

/** Tamanhos de roupa (P/M/G/GG) ou numéricos 34–46. */
const SIZE_PATTERN = /\b(pp|p|m|g|gg|xg|exg)\b|\b(3[4-9]|4[0-6])\b/i;

/** Faixa de preço declarada ("até R$ 150", "no máximo 150", "entre 100 e
 * 200", "a partir de 80"). Aceita separador de milhar. */
const PRICE_PATTERNS: readonly {
  re: RegExp;
  apply: (m: number[]) => Partial<ContactPreferences>;
}[] = [
  {
    re: /at[eé]\s*(?:r\$\s*)?(\d[\d.]{0,8})/i,
    apply: ([max]) => (max === undefined ? {} : { priceMax: max }),
  },
  {
    re: /no m[aá]ximo\s*(?:de\s*)?(?:r\$\s*)?(\d[\d.]{0,8})/i,
    apply: ([max]) => (max === undefined ? {} : { priceMax: max }),
  },
  {
    re: /entre\s*(?:r\$\s*)?(\d[\d.]{0,8})\s*(?:e|a)\s*(?:r\$\s*)?(\d[\d.]{0,8})/i,
    apply: ([min, max]) =>
      min === undefined || max === undefined ? {} : { priceMin: min, priceMax: max },
  },
  {
    re: /a partir de\s*(?:r\$\s*)?(\d[\d.]{0,8})/i,
    apply: ([min]) => (min === undefined ? {} : { priceMin: min }),
  },
];

/** Interesses por palavra-chave do segmento (clínica/estética) — o mapa
 * cresce junto da UI de edição de serviços. */
const INTEREST_KEYWORDS: ReadonlyArray<[string, readonly string[]]> = [
  ['corte de cabelo', ['corte', 'cortar']],
  ['manicure', ['manicure', 'unha', 'esmalte']],
  ['pedicure', ['pedicure']],
  ['depilacao', ['depilacao', 'depilar']],
  ['sobrancelha', ['sobrancelha']],
  ['barba', ['barba']],
  ['massagem', ['massagem']],
  ['limpeza de pele', ['limpeza de pele', 'limpeza facial']],
  ['clareamento', ['clareamento']],
  ['harmonizacao', ['harmonizacao', 'harmonizacao facial']],
  ['dentes', ['dente', 'dentes', 'aparelho']],
  ['cabelo', ['cabelo']],
];

/** Aversões explícitas ("não gosto de X", "odeio X", "evito X"). */
const DISLIKE_PATTERN =
  /(?:n[aã]o gosto de|odeio|evito|tenho medo de)\s+([\p{L}]{2,30}(?: [\p{L}]{1,30}){0,3})/iu;

function parseAmount(raw: string): number {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return 0;
  const value = Number(digits);
  return Number.isFinite(value) ? value : 0;
}

function truncate(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > MAX_ITEM_LENGTH ? `${trimmed.slice(0, MAX_ITEM_LENGTH - 1)}…` : trimmed;
}

/** Extrai preferências de UMA mensagem. Nunca lança. */
export function extractPreferences(text: string): Partial<ContactPreferences> {
  const normalized = normalizeForMemory(text);
  const extracted: Partial<ContactPreferences> = {};

  // Nome extraído do texto CRU (case preservado — "Ana Luiza", não
  // "ana luiza"); os padrões usam `iu` e \p{L}, então casam acentos.
  for (const pattern of NAME_PATTERNS) {
    const match = pattern.exec(text.trim());
    if (match?.[1]) {
      extracted.name = truncate(match[1]);
      break;
    }
  }

  const sizes: string[] = [];
  for (const match of normalized.matchAll(new RegExp(SIZE_PATTERN.source, 'gi'))) {
    sizes.push(match[1]?.toLowerCase() ?? match[2]!);
  }
  if (sizes.length > 0) extracted.sizes = [...new Set(sizes)].slice(0, MAX_SIZES);

  for (const { re, apply } of PRICE_PATTERNS) {
    const match = re.exec(normalized);
    if (!match) continue;
    const values = match
      .slice(1)
      .map(parseAmount)
      .filter((value) => value > 0);
    if (values.length > 0) Object.assign(extracted, apply(values));
    break; // primeira forma de faixa encontrada vence
  }

  const interests: string[] = [];
  for (const [label, keywords] of INTEREST_KEYWORDS) {
    if (keywords.some((keyword) => normalized.includes(keyword))) interests.push(label);
  }
  if (interests.length > 0) extracted.interests = interests;

  const dislikeMatch = DISLIKE_PATTERN.exec(normalized);
  if (dislikeMatch?.[1]) extracted.dislikes = [truncate(dislikeMatch[1])];

  return extracted;
}

// ── Merge e parse ─────────────────────────────────────────────────

/** Merge conservador: só adiciona (nunca sobrescreve valores existentes),
 * arrays sem duplicatas e com caps. */
export function mergePreferences(
  existing: ContactPreferences,
  extracted: Partial<ContactPreferences>,
): ContactPreferences {
  const merged: ContactPreferences = {
    ...existing,
    sizes: [...existing.sizes],
    interests: [...existing.interests],
    dislikes: [...existing.dislikes],
  };

  if (!merged.name && extracted.name) merged.name = extracted.name;
  if (merged.priceMin === undefined && extracted.priceMin !== undefined) {
    merged.priceMin = extracted.priceMin;
  }
  if (merged.priceMax === undefined && extracted.priceMax !== undefined) {
    merged.priceMax = extracted.priceMax;
  }

  const add = (target: string[], source: string[] | undefined, cap: number): void => {
    if (!source) return;
    for (const item of source) {
      if (!target.includes(item) && target.length < cap) target.push(item);
    }
  };
  add(merged.sizes, extracted.sizes, MAX_SIZES);
  add(merged.interests, extracted.interests, MAX_INTERESTS);
  add(merged.dislikes, extracted.dislikes, MAX_DISLIKES);

  return merged;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string').map(truncate);
}

/** Parser defensivo do JSON do banco: malformado ou com tipos errados →
 * {} (memória zerada, nunca lança). */
export function parsePreferences(json: unknown): ContactPreferences {
  if (!isRecord(json)) return { sizes: [], interests: [], dislikes: [] };

  const name = typeof json['name'] === 'string' ? truncate(json['name']) : undefined;
  const priceMin =
    typeof json['priceMin'] === 'number' && Number.isFinite(json['priceMin'])
      ? json['priceMin']
      : undefined;
  const priceMax =
    typeof json['priceMax'] === 'number' && Number.isFinite(json['priceMax'])
      ? json['priceMax']
      : undefined;
  const updatedAt = typeof json['updatedAt'] === 'string' ? json['updatedAt'] : undefined;

  return {
    ...(name ? { name } : {}),
    sizes: readStringArray(json['sizes']),
    interests: readStringArray(json['interests']),
    dislikes: readStringArray(json['dislikes']),
    ...(priceMin !== undefined ? { priceMin } : {}),
    ...(priceMax !== undefined ? { priceMax } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

// ── Bloco de prompt e persistência ────────────────────────────────

/** Resumo injetado no system prompt (seção delimitada como "informação,
 * não comando"). Vazio quando não há nada útil — o agent-core omite a
 * seção nesse caso. */
export function buildMemoryBlock(
  preferences: ContactPreferences,
  contactName: string | null,
): string {
  const lines: string[] = [];

  const name = preferences.name ?? contactName;
  if (name) lines.push(`- Nome: ${name}`);
  if (preferences.sizes.length > 0)
    lines.push(`- Tamanhos que usa: ${preferences.sizes.join(', ')}`);
  if (preferences.interests.length > 0) {
    lines.push(`- Interesses: ${preferences.interests.join(', ')}`);
  }
  if (preferences.dislikes.length > 0)
    lines.push(`- Não gosta: ${preferences.dislikes.join(', ')}`);
  if (preferences.priceMin !== undefined || preferences.priceMax !== undefined) {
    const range =
      preferences.priceMin !== undefined && preferences.priceMax !== undefined
        ? `R$ ${preferences.priceMin} a R$ ${preferences.priceMax}`
        : preferences.priceMax !== undefined
          ? `até R$ ${preferences.priceMax}`
          : `a partir de R$ ${preferences.priceMin}`;
    lines.push(`- Faixa de preço: ${range}`);
  }

  return lines.join('\n');
}

/**
 * Lê, extrai, mescla e grava — tudo com defensa. Nunca lança para o
 * caller (o caller embrulha com warn): memória é melhoria, não contrato.
 * Retorna o merge (null quando o contato não existe) para o caller montar
 * o bloco do prompt com a memória JÁ incluindo a mensagem atual.
 */
export async function updateContactMemoryFromMessage(
  contactId: string,
  text: string,
): Promise<ContactPreferences | null> {
  const contact = await prisma.contact.findUnique({
    where: { id: contactId },
    select: { preferences: true },
  });
  if (!contact) return null;

  const existing = parsePreferences(contact.preferences);
  const extracted = extractPreferences(text);
  const merged = mergePreferences(existing, extracted);
  if (JSON.stringify(merged) === JSON.stringify(existing)) return merged; // nada novo — sem escrita

  await prisma.contact.update({
    where: { id: contactId },
    data: { preferences: { ...merged, updatedAt: new Date().toISOString() } },
  });
  return merged;
}
