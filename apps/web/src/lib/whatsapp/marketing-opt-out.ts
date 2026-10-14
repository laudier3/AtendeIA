// ─── Opt-out de marketing do WhatsApp (Fase 9) ─────────────────────
// Obrigatório pela política da Meta: qualquer contato pede para parar com
// UMA palavra-chave (PARE/SAIR/STOP) e o sistema para de enviar campanhas
// na hora. Worker-safe (usado pelo reply-core no inbound e pelo core de
// campanhas no envio). O telefone é guardado SÓ como sha256 dos dígitos
// (LGPD) — o opt-out é por tenant (controlador), nunca global.

import { createHash } from 'node:crypto';

import { prisma } from '@smartatende/database';

export const MARKETING_OPT_OUT_REPLY =
  'Você foi removido(a) das campanhas de marketing. Nosso atendimento continua normal. 🙌';

/** Mensagens acima disso NUNCA são tratadas como opt-out (frase normal). */
const MAX_OPT_OUT_TEXT = 60;

/** Dígitos do telefone com DDI (padrão do resto do módulo). */
export function normalizePhoneDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

/** sha256 dos dígitos — o formato gravado em MarketingOptOut.phoneHash. */
export function hashPhone(phone: string): string {
  return createHash('sha256').update(normalizePhoneDigits(phone)).digest('hex');
}

/**
 * true quando a mensagem É um pedido de opt-out: texto curto contendo a
 * PALAVRA isolada ("pare", "pare por favor", "quero sair") — nunca
 * "aparentemente"/"parabéns"/"pareça" nem frases longas de conversa
 * normal. O texto é quebrado por não-letras e comparado palavra a
 * palavra (fronteira por caractere não-letra, incluindo acentuados).
 */
export function detectOptOutRequest(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_OPT_OUT_TEXT) return false;
  const words = trimmed
    .toUpperCase()
    .split(/[^A-ZÀ-ÖØ-öø-ÿ]+/)
    .filter(Boolean);
  return words.some((word) => word === 'PARE' || word === 'SAIR' || word === 'STOP');
}

/**
 * Registra o opt-out (idempotente). `emailHash` é obrigatório no modelo
 * (herança do fluxo de e-mail): sentinela determinística única por
 * telefone — nunca um e-mail real. Falha é aviso, nunca erro do caller.
 */
export async function registerWhatsAppOptOut(tenantId: string, phone: string): Promise<void> {
  const phoneHash = hashPhone(phone);
  try {
    const emailHash = createHash('sha256').update(`phone:${phoneHash}`).digest('hex');
    await prisma.marketingOptOut.upsert({
      where: { tenantId_phoneHash: { tenantId, phoneHash } },
      create: { tenantId, phoneHash, emailHash },
      update: {},
    });
  } catch (error) {
    console.warn('[whatsapp] falha ao registrar opt-out de marketing:', error);
  }
}

/** true quando o telefone pediu para sair das campanhas DESTE tenant. */
export async function isWhatsAppOptedOut(tenantId: string, phone: string): Promise<boolean> {
  const row = await prisma.marketingOptOut.findUnique({
    where: { tenantId_phoneHash: { tenantId, phoneHash: hashPhone(phone) } },
    select: { id: true },
  });
  return row !== null;
}
