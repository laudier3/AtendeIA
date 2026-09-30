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
//   - opt-out por keyword/zona (marketing-opt-out) filtra no envio;
//   - envio template | imagem+legenda | texto, com fallback #131030 por
//     conexão (mesmo padrão do envio do humano no painel);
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
  WhatsAppGraphApiError,
} from '@/lib/whatsapp/graph';
import { previewFromBody } from '@/lib/whatsapp/inbound-core';
import { isWhatsAppOptedOut } from '@/lib/whatsapp/marketing-opt-out';
import { publishConversationEvent } from '@/lib/whatsapp/realtime';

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

/** Gate falho (assinatura/conexões) — retryável; na última tentativa o
 * processador converte em FAILED com este código por destinatário. */
export class CampaignGateError extends Error {
  readonly code: 'ASSINATURA_INATIVA' | 'SEM_CONEXAO_ATIVA';

  constructor(code: 'ASSINATURA_INATIVA' | 'SEM_CONEXAO_ATIVA') {
    super(code);
    this.name = 'CampaignGateError';
    this.code = code;
  }
}

/** Janela da Meta para envio business-initiated sem template: 24h. */
export const MARKETING_WINDOW_MS = 24 * 60 * 60 * 1000;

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
};

type ConnectionCandidate = {
  id: string;
  phoneNumberId: string;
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
  data: { status: 'SENT' | 'FAILED' | 'OPTED_OUT'; error?: string; sentAt?: Date },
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
    select: { id: true, phoneNumberId: true, accessTokenEncrypted: true },
  });
  if (connections.length === 0) {
    throw new CampaignGateError('SEM_CONEXAO_ATIVA');
  }

  // 3. Recipients PENDING (checkpoint) e janela de 24h (só sem template).
  const recipients: RecipientRow[] = await prisma.campaignRecipient.findMany({
    where: { campaignId, status: 'PENDING' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, contactId: true, phone: true },
  });
  const contactIds = recipients
    .map((recipient) => recipient.contactId)
    .filter((contactId): contactId is string => contactId !== null);
  const windowMap = campaign.templateName
    ? new Map<string, true>()
    : await loadWindowMap(campaign.tenantId, contactIds, now);

  const offer: CampaignOffer = {
    title: campaign.offerTitle ?? 'Oferta especial',
    priceLabel: campaign.offerPriceLabel,
    url: campaign.offerUrl ?? '',
  };
  const caption = buildOfferCaption(offer, campaign.content);
  const templateBody = buildTemplateBody(offer, campaign.content);
  const plainText = buildCompanyPageText(offer, campaign.content);

  const authSecret = process.env.AUTH_SECRET;

  // 4. Loop sequencial com pacing — o envio de cada destinatário é
  //    independente: falha individual marca e continua; sistêmica lança.
  let sent = 0;
  let failed = 0;
  let attempted = 0;
  for (const recipient of recipients) {
    if (attempted > 0) await sleep(pacingMs);
    attempted++;

    if (!recipient.phone) {
      await markRecipient(recipient.id, { status: 'FAILED', error: 'FALHA_INTERNA' });
      failed++;
      continue;
    }

    if (await isWhatsAppOptedOut(campaign.tenantId, recipient.phone)) {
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

    // Envio com fallback #131030 por conexão (padrão do painel): a lista
    // de destinatários permitidos é por número na Meta.
    let messageId: string | null = null;
    let sentConnection: ConnectionCandidate | null = null;
    for (const candidate of connections) {
      const accessToken = authSecret
        ? decryptSecret(candidate.accessTokenEncrypted, authSecret)
        : null;
      if (!accessToken) continue;
      try {
        const sentMessage = campaign.templateName
          ? await sendWhatsAppTemplateMessage({
              accessToken,
              phoneNumberId: candidate.phoneNumberId,
              to: recipient.phone,
              templateName: campaign.templateName,
              languageCode: campaign.templateLanguage ?? 'pt_BR',
              bodyText: templateBody.body,
            })
          : campaign.offerImageUrl
            ? await sendWhatsAppImageMessage({
                accessToken,
                phoneNumberId: candidate.phoneNumberId,
                to: recipient.phone,
                imageUrl: campaign.offerImageUrl,
                caption: caption.body,
              })
            : await sendWhatsAppTextMessage({
                accessToken,
                phoneNumberId: candidate.phoneNumberId,
                to: recipient.phone,
                body: plainText.body,
              });
        messageId = sentMessage.messageId;
        sentConnection = candidate;
        break;
      } catch (error) {
        if (
          error instanceof WhatsAppGraphApiError &&
          error.status === 400 &&
          error.message.includes('#131030')
        ) {
          continue; // outro número do tenant pode alcançar este contato
        }
        throw error; // 429/5xx/401/rede/400 de outra natureza → retry
      }
    }

    if (!messageId || !sentConnection) {
      await markRecipient(recipient.id, { status: 'FAILED', error: 'SEM_CONEXAO_DISPONIVEL' });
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

    await markRecipient(recipient.id, { status: 'SENT', sentAt: new Date() });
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
 * SEM_CONEXAO_ATIVA) ou FALHA_INTERNA. Só mexe em quem ainda está
 * SENDING/PENDING — um envio que terminou não é desfeito.
 */
export async function failCampaignExhausted(
  campaignId: string,
  gateCode?: 'ASSINATURA_INATIVA' | 'SEM_CONEXAO_ATIVA',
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
