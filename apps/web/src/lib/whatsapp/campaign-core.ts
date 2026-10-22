// ─── Core de envio de campanhas de WhatsApp (Fase 9) ───────────────
// Worker-safe (sem server-only/next/*): importado pelo processador do
// worker. Regras do plano:
//   - claim atômico SCHEDULED|SENDING → SENDING (count=0 → skip): a
//     corrida sweep × delayed job × retry nunca duplica envio;
//   - checkpoint = só recipients PENDING: erro sistêmico relança e o
//     retry retoma de onde parou; erro POR DESTINATÁRIO (fora da janela,
//     #131030 sem conexão restante) marca FAILED e continua;
//   - sem template aprovado, só contatos com inbound nas últimas 24h
//     (política da Meta); com template, envia para todos;
//   - template PRÉ-VALIDADO na Meta (fail-closed): APPROVED + MARKETING +
//     idioma + formato exato do envio — inválido vira gate TEMPLATE_INVALIDO;
//   - consentimento por destinatário (consentedAt) e telefone wa_id válido
//     (com DDI) são exigidos no caminho REAL de envio;
//   - opt-out por keyword/zona (marketing-opt-out) filtra no envio; o code
//     131050 da Meta (opt-out nativo) também registra e marca OPTED_OUT;
//   - erros POR DESTINATÁRIO (131026/131047/131049/131021) viram erro no
//     relatório sem derrubar a campanha; só erro sistêmico relança;
//     codes por destinatário (131030/131048/131026/131047/131049) tentam
//     a PRÓXIMA conexão antes de desistir do contato (cada número tem a
//     própria lista de permitidos na Meta);
//   - envio template | imagem+legenda | texto, com fallback #131030/#131048
//     por conexão (mesmo padrão do envio do humano no painel);
//   - nada relança DEPOIS do envio no Graph (retry reenviaria) — o
//     padrão do reply-core.

import { prisma } from '@smartatende/database';

import { tenantHasActiveSubscription } from '@/lib/subscription-core';
import { decryptSecret } from '@/lib/whatsapp/crypto';
import {
  buildCompanyPageText,
  buildOfferCaption,
  buildTemplateBody,
  type CampaignOffer,
} from '@/lib/whatsapp/campaign-message';
import {
  appendMessageAndTouch,
  getOrCreateOpenConversation,
} from '@/lib/whatsapp/conversation-core';
import {
  sendWhatsAppImageMessage,
  sendWhatsAppTemplateMessage,
  sendWhatsAppTextMessage,
  getMessageTemplates,
  isDefinitiveConnectionError,
  WhatsAppGraphApiError,
} from '@/lib/whatsapp/graph';
import { previewFromBody } from '@/lib/whatsapp/inbound-core';
import {
  isWhatsAppOptedOut,
  normalizePhoneDigits,
  registerWhatsAppOptOut,
} from '@/lib/whatsapp/marketing-opt-out';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';
import { validateMarketingTemplate } from '@/lib/whatsapp/template-validation';

export type CampaignRunDeps = {
  /** Relógio injetável (testes de janela de 24h). */
  now?: Date;
  /** Intervalo entre envios (Meta recomenda ~300ms). */
  pacingMs?: number;
};

export type CampaignRunResult = {
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  sent: number;
  failed: number;
  reason?: string;
};

/** Gate falho (assinatura/conexões/template) — retryável; na última
 * tentativa o processador converte em FAILED com este código por
 * destinatário. `reason` é mensagem nossa (sem PII) para o log. */
export class CampaignGateError extends Error {
  readonly code: 'ASSINATURA_INATIVA' | 'SEM_CONEXAO_ATIVA' | 'TEMPLATE_INVALIDO' | 'WABA_INVALIDO';
  readonly reason?: string;

  constructor(
    code: 'ASSINATURA_INATIVA' | 'SEM_CONEXAO_ATIVA' | 'TEMPLATE_INVALIDO' | 'WABA_INVALIDO',
    reason?: string,
  ) {
    super(reason ?? code);
    this.name = 'CampaignGateError';
    this.code = code;
    if (reason !== undefined) this.reason = reason;
  }
}

/** Janela da Meta para envio business-initiated sem template: 24h. */
export const MARKETING_WINDOW_MS = 24 * 60 * 60 * 1000;

/** wa_id válido da Meta: dígitos com código do país (7–15). Manual
 * leads sem DDI caem fora e viram TELEFONE_INVALIDO no relatório —
 * enviar número sem país poderia alcançar OUTRO número no mundo. */
const VALID_WA_ID = /^[1-9]\d{7,14}$/;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Mapa contactId → teve inbound dentro da janela (UM findMany ordenado;
 * o primeiro de cada contato já é o mais recente — mensagens vêm em
 * ordem cronológica).
 */
export async function loadWindowMap(
  tenantId: string,
  contactIds: string[],
  now: Date,
): Promise<Map<string, true>> {
  const windowMap = new Map<string, true>();
  if (contactIds.length === 0) return windowMap;

  const cutoff = new Date(now.getTime() - MARKETING_WINDOW_MS);
  const messages = await prisma.message.findMany({
    where: {
      direction: 'INBOUND',
      createdAt: { gt: cutoff },
      conversation: { tenantId, contactId: { in: contactIds } },
    },
    orderBy: { createdAt: 'desc' },
    select: { conversation: { select: { contactId: true } } },
  });
  for (const message of messages) {
    const contactId = message.conversation.contactId;
    if (contactId && !windowMap.has(contactId)) windowMap.set(contactId, true);
  }
  return windowMap;
}

type RecipientRow = {
  id: string;
  contactId: string | null;
  phone: string | null;
  consentedAt: Date | null;
};

type ConnectionCandidate = {
  id: string;
  phoneNumberId: string;
  businessAccountId: string;
  accessTokenEncrypted: string;
};

type CampaignSnapshot = {
  tenantId: string;
  content: string;
  templateName: string | null;
  templateLanguage: string | null;
  offerTitle: string | null;
  offerImageUrl: string | null;
  offerPriceLabel: string | null;
  offerUrl: string | null;
};

/** Marca UM destinatário (só se ainda PENDING — checkpoint do retry). */
async function markRecipient(
  recipientId: string,
  data: {
    status: 'SENT' | 'FAILED' | 'OPTED_OUT';
    error?: string;
    sentAt?: Date;
    messageId?: string;
  },
): Promise<void> {
  await prisma.campaignRecipient.updateMany({
    where: { id: recipientId, status: 'PENDING' },
    data,
  });
}

/**
 * Processa a campanha até o fim (checkpoint = PENDING). Lança em erro
 * sistêmico (retry) — recipients já marcados ficam; o retry retoma.
 * SKIPPED = outro job reivindicou, cancelaram ou o job disparou cedo.
 */
export async function processWhatsAppCampaign(
  campaignId: string,
  deps: CampaignRunDeps = {},
): Promise<CampaignRunResult> {
  const now = deps.now ?? new Date();
  const pacingMs = deps.pacingMs ?? 300;

  // 1. Claim atômico: SCHEDULED (1ª vez) ou SENDING (retry do MESMO job —
  //    jobId dedupe garante que só existe um job por campanha). Campanha
  //    ainda não vencida → job cedo (relógio/retry imediato) → skip.
  const claim = await prisma.campaign.updateMany({
    where: {
      id: campaignId,
      status: { in: ['SCHEDULED', 'SENDING'] },
      OR: [{ scheduledAt: null }, { scheduledAt: { lte: now } }],
    },
    data: { status: 'SENDING', sentAt: now },
  });
  if (claim.count === 0) {
    const current = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { status: true },
    });
    return {
      status: 'SKIPPED',
      sent: 0,
      failed: 0,
      reason: current ? `current:${current.status}` : 'missing',
    };
  }

  const campaign = (await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      tenantId: true,
      content: true,
      templateName: true,
      templateLanguage: true,
      offerTitle: true,
      offerImageUrl: true,
      offerPriceLabel: true,
      offerUrl: true,
    },
  })) as CampaignSnapshot | null;
  if (!campaign) return { status: 'SKIPPED', sent: 0, failed: 0, reason: 'missing' };

  // 2. Gates (retryáveis): assinatura ativa e conexões ACTIVE com token
  //    não expirado (tokenExpiresAt null = não expira).
  if (!(await tenantHasActiveSubscription(campaign.tenantId))) {
    throw new CampaignGateError('ASSINATURA_INATIVA');
  }
  const connections = await prisma.whatsAppConnection.findMany({
    where: {
      tenantId: campaign.tenantId,
      status: 'ACTIVE',
      OR: [{ tokenExpiresAt: null }, { tokenExpiresAt: { gt: now } }],
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, phoneNumberId: true, businessAccountId: true, accessTokenEncrypted: true },
  });
  if (connections.length === 0) {
    throw new CampaignGateError('SEM_CONEXAO_ATIVA');
  }

  // 3. Recipients PENDING (checkpoint) e janela de 24h (só sem template).
  const recipients: RecipientRow[] = await prisma.campaignRecipient.findMany({
    where: { campaignId, status: 'PENDING' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, contactId: true, phone: true, consentedAt: true },
  });
  const contactIds = recipients
    .map((recipient) => recipient.contactId)
    .filter((contactId): contactId is string => contactId !== null);
  const windowMap = campaign.templateName
    ? new Map<string, true>()
    : await loadWindowMap(campaign.tenantId, contactIds, now);

  // Oferta: snapshot dos 3 campos — sem link (offerTitle/offerUrl nulos,
  // campanha criada/editada "sem link") o texto sai só com o custom.
  const offer: CampaignOffer | null =
    campaign.offerTitle && campaign.offerUrl
      ? {
          title: campaign.offerTitle,
          priceLabel: campaign.offerPriceLabel,
          url: campaign.offerUrl,
        }
      : null;
  const caption = buildOfferCaption(offer, campaign.content);
  const templateBody = buildTemplateBody(offer, campaign.content);
  const plainText = buildCompanyPageText(offer, campaign.content);

  const authSecret = process.env.AUTH_SECRET;

  // 3b. Pré-validação do template na Meta (fail-closed): só conexões cuja
  //     conta WABA tem o template APPROVED, MARKETING, no idioma escolhido
  //     e no formato exato do envio participam. Inválido/ausente → gate
  //     retryável (o dono pode aprovar o template entre tentativas);
  //     a validação no agendamento é UX — ESTA é a autoritativa.
  //     Tolerância POR CONEXÃO (correção do incidente de produção):
  //     - erro DEFINITIVO (WABA id inexistente/token sem permissão) pula
  //       a conexão — um número quebrado não derruba a campanha inteira;
  //     - erro de INFRA (429/5xx/rede) também pula, vira gate retryável
  //       se nada restar;
  //     - só quando TODAS as conexões com token estão definitivamente
  //       quebradas o gate é WABA_INVALIDO (mensagem honesta no painel).
  let sendConnections: ConnectionCandidate[] = connections;
  if (campaign.templateName) {
    const expectedLanguage = campaign.templateLanguage ?? 'pt_BR';
    const usable: ConnectionCandidate[] = [];
    let tokenCount = 0;
    let brokenCount = 0;
    let validatedCount = 0;
    let invalidReason =
      'não encontrado na conta WhatsApp Business (nome e idioma precisam casar exatamente com a Meta).';
    let infraReason: string | null = null;
    for (const candidate of connections) {
      const accessToken = authSecret
        ? decryptSecret(candidate.accessTokenEncrypted, authSecret)
        : null;
      if (!accessToken) continue;
      tokenCount++;
      let templates;
      try {
        templates = await getMessageTemplates(candidate.businessAccountId, accessToken);
      } catch (error) {
        if (error instanceof WhatsAppGraphApiError && isDefinitiveConnectionError(error)) {
          brokenCount++;
          console.warn(
            `[campaign] conexão com dados inválidos pulada na pré-validação do template (status ${error.status}/code ${String(error.code)}): ${error.message}`,
          );
          continue;
        }
        if (error instanceof WhatsAppGraphApiError) {
          infraReason = error.message;
          continue;
        }
        throw error;
      }
      validatedCount++;
      const match = templates.find(
        (template) =>
          template.name === campaign.templateName && template.language === expectedLanguage,
      );
      const validation = validateMarketingTemplate(match);
      if (validation.ok) usable.push(candidate);
      else invalidReason = validation.reason;
    }
    if (usable.length === 0) {
      if (tokenCount > 0 && brokenCount === tokenCount) {
        throw new CampaignGateError(
          'WABA_INVALIDO',
          'todas as conexões têm ID de conta WhatsApp Business inválido — reconecte o número.',
        );
      }
      if (validatedCount > 0) {
        throw new CampaignGateError('TEMPLATE_INVALIDO', invalidReason);
      }
      throw new CampaignGateError('SEM_CONEXAO_ATIVA', infraReason ?? undefined);
    }
    sendConnections = usable;
  }

  // 4. Loop sequencial com pacing — o envio de cada destinatário é
  //    independente: falha individual marca e continua; sistêmica lança.
  let sent = 0;
  let failed = 0;
  let attempted = 0;
  for (const recipient of recipients) {
    if (attempted > 0) await sleep(pacingMs);
    attempted++;

    // Telefone normalizado (dígitos) + formato wa_id válido (com DDI):
    // número sem código do país poderia alcançar OUTRO número no mundo.
    const to = recipient.phone ? normalizePhoneDigits(recipient.phone) : null;
    if (!to || !VALID_WA_ID.test(to)) {
      await markRecipient(recipient.id, { status: 'FAILED', error: 'TELEFONE_INVALIDO' });
      failed++;
      continue;
    }

    // Consentimento por destinatário (LGPD): linha sem consentedAt NUNCA
    // envia — o gate vive no caminho REAL de envio, não só na interface.
    if (!recipient.consentedAt) {
      await markRecipient(recipient.id, { status: 'FAILED', error: 'SEM_CONSENTIMENTO' });
      failed++;
      continue;
    }

    if (await isWhatsAppOptedOut(campaign.tenantId, to)) {
      await markRecipient(recipient.id, { status: 'OPTED_OUT' });
      continue;
    }

    // Política Meta "os dois": com template aprovado envia para todos;
    // sem template, só quem escreveu nas últimas 24h (fora → FAILED).
    if (!campaign.templateName && (!recipient.contactId || !windowMap.has(recipient.contactId))) {
      await markRecipient(recipient.id, { status: 'FAILED', error: 'FORA_DA_JANELA_24H' });
      failed++;
      continue;
    }

    // Envio com fallback por conexão (padrão do painel): a lista de
    // destinatários permitidos é por número na Meta. Falha POR
    // DESTINATÁRIO (codes oficiais da Cloud API) vira erro no relatório e
    // NUNCA derruba a campanha; só erro sistêmico lança (retry do job sem
    // duplicar — o checkpoint de PENDING retoma de onde parou).
    let messageId: string | null = null;
    let sentConnection: ConnectionCandidate | null = null;
    let terminalError: string | null = null;
    let optedOutByMeta = false;
    for (const candidate of sendConnections) {
      const accessToken = authSecret
        ? decryptSecret(candidate.accessTokenEncrypted, authSecret)
        : null;
      if (!accessToken) continue;
      try {
        const sentMessage = campaign.templateName
          ? await sendWhatsAppTemplateMessage({
              accessToken,
              phoneNumberId: candidate.phoneNumberId,
              to,
              templateName: campaign.templateName,
              languageCode: campaign.templateLanguage ?? 'pt_BR',
              bodyText: templateBody.body,
            })
          : campaign.offerImageUrl
            ? await sendWhatsAppImageMessage({
                accessToken,
                phoneNumberId: candidate.phoneNumberId,
                to,
                imageUrl: campaign.offerImageUrl,
                caption: caption.body,
              })
            : await sendWhatsAppTextMessage({
                accessToken,
                phoneNumberId: candidate.phoneNumberId,
                to,
                body: plainText.body,
              });
        messageId = sentMessage.messageId;
        sentConnection = candidate;
        break;
      } catch (error) {
        if (!(error instanceof WhatsAppGraphApiError)) throw error;

        // Outro número do tenant pode alcançar este contato: codes POR
        // DESTINATÁRIO (131030/131048/131026/131047/131049) seguem para a
        // PRÓXIMA conexão — a lista de permitidos e a janela de 24h são
        // por número (a primeira conexão não decide o destinatário).
        if (
          error.code === 131030 ||
          error.code === 131048 ||
          error.code === 131026 ||
          error.code === 131047 ||
          error.code === 131049
        ) {
          if (error.code === 131047) terminalError = 'FORA_DA_JANELA_24H';
          else if (error.code === 131026) terminalError = 'NAO_ENTREGAVEL';
          else if (error.code === 131049) terminalError = 'ENVIO_RETIDO';
          continue;
        }

        // Contato pediu descadastro DIRETO na Meta (opt-out de marketing
        // nativo do WhatsApp): registra o opt-out local e marca OPTED_OUT
        // — política: nunca insistir em quem pediu para sair.
        if (error.code === 131050) {
          optedOutByMeta = true;
          break;
        }

        // Número inexistente no WhatsApp: veredicto DO destinatário —
        // nenhuma conexão alcançaria.
        if (error.code === 131021) {
          terminalError = 'TELEFONE_INVALIDO';
          break;
        }

        throw error; // 429/5xx/401/rede/400 inesperado → retry
      }
    }

    if (optedOutByMeta) {
      await registerWhatsAppOptOut(campaign.tenantId, to);
      await markRecipient(recipient.id, { status: 'OPTED_OUT' });
      continue;
    }

    if (!messageId || !sentConnection) {
      await markRecipient(recipient.id, {
        status: 'FAILED',
        error: terminalError ?? 'SEM_CONEXAO_DISPONIVEL',
      });
      failed++;
      continue;
    }

    // Daqui em diante NADA relança (retry reenviaria a mensagem). A
    // oferta entra no feed do painel como OUTBOUND da conversa do contato.
    if (recipient.contactId) {
      try {
        const conversation = await getOrCreateOpenConversation(
          campaign.tenantId,
          recipient.contactId,
          sentConnection.id,
        );
        const sentBody = campaign.templateName
          ? templateBody.body
          : campaign.offerImageUrl
            ? caption.body
            : plainText.body;
        await appendMessageAndTouch({
          conversationId: conversation.id,
          direction: 'OUTBOUND',
          body: sentBody,
          preview: previewFromBody(sentBody),
          status: 'OPEN',
          externalId: messageId,
          preserveUnread: true,
        });
        await publishConversationEvent({
          tenantId: campaign.tenantId,
          conversationId: conversation.id,
          type: 'message',
        });
      } catch (error) {
        console.warn('[campaign] falha ao persistir envio da campanha:', error);
      }
    } else {
      console.warn(
        `[campaign] destinatário ${recipient.id} sem contato — envio sem feed (contato excluído).`,
      );
    }

    await markRecipient(recipient.id, {
      status: 'SENT',
      sentAt: new Date(),
      // âncora do webhook de entrega: `failed` da Meta rebaixa o
      // destinatário no relatório (status-core).
      messageId,
    });
    sent++;
  }

  // 5. Fim: campanha SENT (só se ainda SENDING — cancelamento durante o
  //    envio não existe por design; o updateMany guarda contra retry).
  await prisma.campaign.updateMany({
    where: { id: campaignId, status: 'SENDING' },
    data: { status: 'SENT' },
  });
  return { status: 'SENT', sent, failed };
}

/**
 * Última tentativa esgotada (chamado pelo processador): campanha FAILED e
 * PENDING → FAILED com o código do gate (ASSINATURA_INATIVA/
 * SEM_CONEXAO_ATIVA/TEMPLATE_INVALIDO/WABA_INVALIDO) ou FALHA_INTERNA.
 * Só mexe em quem ainda está SENDING/PENDING — um envio que terminou não
 * é desfeito.
 */
export async function failCampaignExhausted(
  campaignId: string,
  gateCode?: 'ASSINATURA_INATIVA' | 'SEM_CONEXAO_ATIVA' | 'TEMPLATE_INVALIDO' | 'WABA_INVALIDO',
): Promise<void> {
  const error = gateCode ?? 'FALHA_INTERNA';
  await prisma.$transaction([
    prisma.campaign.updateMany({
      where: { id: campaignId, status: 'SENDING' },
      data: { status: 'FAILED' },
    }),
    prisma.campaignRecipient.updateMany({
      where: { campaignId, status: 'PENDING' },
      data: { status: 'FAILED', error },
    }),
  ]);
}
