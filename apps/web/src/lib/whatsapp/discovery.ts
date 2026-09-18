// ─── Descoberta de números a partir do token (Fase 7) ────────────
// Puro (sem server-only/Next): o token viaja SÓ do servidor para a API
// da Meta — nunca ao navegador nem a logs (erros sanitizados, contrato
// do graph.ts). "Conectar só com o token": o painel cola o token de
// acesso e este módulo descobre WABA(s) e número(s) na API da Meta.
//
// Estratégias em cadeia (qualquer falha/estrutura inesperada → próxima):
//   1. debug_token?input_token=…  → granular_scopes[whatsapp_business_
//      management].target_ids     = WABA ids (comportamento varia entre
//      apps — parsing defensivo; app token id|secret quando disponível).
//   2. /me/businesses → owned_whatsapp_business_accounts = WABA ids.
//   3. /{waba_id}/phone_numbers   → id + display_phone_number +
//      verified_name (nome/telefone amigáveis para o card do painel).
// Esgotadas sem resultado → null: a UI oferece o modo manual.

import { graphGet, WHATSAPP_GRAPH_VERSION } from '@/lib/whatsapp/graph';

export type DiscoveredWhatsAppNumber = {
  phoneNumberId: string;
  businessAccountId: string;
  /** Nome verificado na Meta (ex.: "A Loja") — null se ausente. */
  displayName: string | null;
  /** Telefone com código do país, sem + (ex.: "5511999990000"). */
  displayPhoneNumber: string | null;
};

/**
 * Formata o display_phone_number da Meta para exibição ("5511999990000" →
 * "+55 11 99999-0000"). Número fora do formato BR → "+<número>"; null →
 * null. Puro — usado no card do painel e no picker do formulário.
 */
export function formatBrPhone(phone: string | null): string | null {
  if (!phone) return null;
  if (!/^55\d{10,11}$/.test(phone)) return `+${phone}`;
  const ddd = phone.slice(2, 4);
  const local = phone.slice(4);
  return `+55 ${ddd} ${local.slice(0, 5)}-${local.slice(5)}`;
}

/** IDs numéricos da Meta (a resposta é não-confiável — nunca exagerar). */
function isMetaId(value: unknown): value is string {
  return typeof value === 'string' && /^\d{8,64}$/.test(value);
}

/**
 * Estratégia 1: debug_token. O token de system user depura a si mesmo
 * (Bearer = o próprio token) ou, preferencialmente, o app token (id|secret)
 * quando o servidor o tem — mais estável. Sem resultado → null.
 */
async function wabaIdsViaDebugToken(
  accessToken: string,
  appToken: string | null,
): Promise<string[] | null> {
  const inspectToken = appToken ?? accessToken;
  const payload = await graphGet(
    `${WHATSAPP_GRAPH_VERSION}/debug_token?input_token=${encodeURIComponent(accessToken)}`,
    inspectToken,
  );
  const data = (payload as { data?: unknown }).data;
  const granularScopes = (data as { granular_scopes?: unknown } | null | undefined)
    ?.granular_scopes;
  if (!Array.isArray(granularScopes)) return null;

  const ids: string[] = [];
  for (const entry of granularScopes) {
    const scope = (entry as { scope?: unknown }).scope;
    if (scope !== 'whatsapp_business_management') continue;
    const targetIds = (entry as { target_ids?: unknown }).target_ids;
    if (Array.isArray(targetIds)) {
      for (const id of targetIds) if (isMetaId(id)) ids.push(id);
    }
  }
  return ids.length > 0 ? [...new Set(ids)].slice(0, 10) : null;
}

/**
 * Estratégia 2: /me/businesses → contas WABA de cada business. O token de
 * system user pode não ter acesso ao edge — qualquer falha → null.
 */
async function wabaIdsViaBusinesses(accessToken: string): Promise<string[] | null> {
  const payload = await graphGet(`${WHATSAPP_GRAPH_VERSION}/me/businesses?fields=id`, accessToken);
  const businesses = (payload as { data?: unknown }).data;
  if (!Array.isArray(businesses)) return null;

  const ids: string[] = [];
  for (const business of businesses.slice(0, 10)) {
    const businessId = (business as { id?: unknown }).id;
    if (!isMetaId(businessId)) continue;
    try {
      const owned = await graphGet(
        `${WHATSAPP_GRAPH_VERSION}/${businessId}/owned_whatsapp_business_accounts?fields=id`,
        accessToken,
      );
      const wabas = (owned as { data?: unknown }).data;
      if (Array.isArray(wabas)) {
        for (const waba of wabas) {
          const wabaId = (waba as { id?: unknown }).id;
          if (isMetaId(wabaId)) ids.push(wabaId);
        }
      }
    } catch {
      // Este business não expôs WABAs — segue para o próximo.
    }
  }
  return ids.length > 0 ? [...new Set(ids)].slice(0, 10) : null;
}

/** Números de UMA conta WABA. Sem resultado/inválida → null. */
async function numbersOfWaba(
  wabaId: string,
  accessToken: string,
): Promise<DiscoveredWhatsAppNumber[] | null> {
  const payload = await graphGet(
    `${WHATSAPP_GRAPH_VERSION}/${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name`,
    accessToken,
  );
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;

  const numbers: DiscoveredWhatsAppNumber[] = [];
  for (const entry of data.slice(0, 50)) {
    const id = (entry as { id?: unknown }).id;
    if (!isMetaId(id)) continue;
    const displayPhoneNumber = (entry as { display_phone_number?: unknown }).display_phone_number;
    const displayName = (entry as { verified_name?: unknown }).verified_name;
    numbers.push({
      phoneNumberId: id,
      businessAccountId: wabaId,
      displayPhoneNumber:
        typeof displayPhoneNumber === 'string' && displayPhoneNumber.length > 0
          ? displayPhoneNumber
          : null,
      displayName: typeof displayName === 'string' && displayName.length > 0 ? displayName : null,
    });
  }
  return numbers.length > 0 ? numbers : null;
}

/**
 * Descobre os números de WhatsApp acessíveis ao token. `appToken` (do env
 * WHATSAPP_APP_ID|SECRET) torna a estratégia debug_token mais estável —
 * sem ele, o próprio token se inspeciona. Nada funcionou → null.
 */
export async function discoverWhatsAppNumbers(
  accessToken: string,
  appToken: string | null = null,
): Promise<DiscoveredWhatsAppNumber[] | null> {
  let wabaIds: string[] | null = null;
  try {
    wabaIds = await wabaIdsViaDebugToken(accessToken, appToken);
  } catch {
    wabaIds = null;
  }
  if (wabaIds === null) {
    try {
      wabaIds = await wabaIdsViaBusinesses(accessToken);
    } catch {
      wabaIds = null;
    }
  }
  if (wabaIds === null) return null;

  const numbers: DiscoveredWhatsAppNumber[] = [];
  for (const wabaId of wabaIds) {
    try {
      const found = await numbersOfWaba(wabaId, accessToken);
      if (found) numbers.push(...found);
    } catch {
      // Este WABA não expôs números — segue para o próximo.
    }
  }
  return numbers.length > 0 ? numbers : null;
}
