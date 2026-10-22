// ─── Servidor de campanhas de WhatsApp (Fase 9) ────────────────────
// Server-only (next/navigation no caller — aqui só prisma + libs):
// agendamento, cancelamento e relatório. Regras:
//   - rate limit 5/h por tenant + cota mensal UNIFICADA do plano
//     (`campaignsPerMonth`): e-mail conta sentAt do mês; WhatsApp conta
//     createdAt do mês com status ≠ CANCELLED (a cota é RESERVADA no
//     agendamento, não no envio);
//   - data/hora em Brasília (helpers do scheduling-core): +5min..+30d;
//   - contatos por ids tenant-scoped COM telefone; ids de outro tenant
//     são descartados silenciosamente (anti-IDOR); zero restantes → erro;
//   - filtro de opt-out antes de criar qualquer linha;
//   - oferta revalidada contra o tenant (SiteOffer de um Site do tenant);
//     a campanha grava SNAPSHOT (sobrevive a rescan/delete do site);
//   - transação Campaign SCHEDULED + recipients PENDING consentedAt;
//   - audit SEM PII (nunca números/e-mails/conteúdo — só contagens);
//   - delayed job BullMQ; falha ao enfileirar é aviso (o sweep cobre).

import 'server-only';

import { prisma } from '@smartatende/database';

import {
  brazilDateTimeToUtc,
  MAX_SCHEDULE_AHEAD_MS,
  MIN_SCHEDULE_AHEAD_MS,
} from '@/lib/agenda/scheduling-core';
import { readPlanLimit } from '@/lib/plan-limits';
import { checkCampaignRateLimit } from '@/lib/rate-limit';
import {
  scheduleCampaignJob,
  removeCampaignJob,
  enqueueCampaignNow,
} from '@/lib/whatsapp/campaign-queue';
import { loadWindowMap } from '@/lib/whatsapp/campaign-core';
import { decryptSecret } from '@/lib/whatsapp/crypto';
import {
  getMessageTemplates,
  isDefinitiveConnectionError,
  WhatsAppGraphApiError,
} from '@/lib/whatsapp/graph';
import { hashPhone, normalizePhoneDigits } from '@/lib/whatsapp/marketing-opt-out';
import { validateMarketingTemplate } from '@/lib/whatsapp/template-validation';

/** Erro de agendamento — mensagem honesta direto para a action. */
export class CampaignScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CampaignScheduleError';
  }
}

/** Limite mensal unificado do plano (e-mail + WhatsApp) estourado. */
export class CampaignMonthlyLimitError extends Error {
  constructor(limit: number) {
    super(
      `Limite mensal de campanhas atingido (${limit} por mês neste plano). Atualize o plano para enviar mais.`,
    );
    this.name = 'CampaignMonthlyLimitError';
  }
}

export type ScheduleWhatsAppCampaignInput = {
  contactIds: string[];
  /** null = campanha sem link (só o texto). */
  offerId: string | null;
  content: string;
  templateName?: string | undefined;
  templateLanguage?: string | undefined;
  scheduleDate: string; // 'YYYY-MM-DD'
  scheduleTime: string; // 'HH:MM'
};

export type ScheduleWhatsAppCampaignResult = {
  campaignId: string;
  scheduledAt: Date;
  recipientCount: number;
  /** Contatos com WhatsApp descartados por opt-out ANTES da criação. */
  optedOutCount: number;
  /** Contatos dentro da janela de 24h (exibição, sem template). */
  windowCount: number;
};

/** Pré-validação do template na Meta (UX honesta): bloqueia quando o
 * template não existe/não está aprovado/não é MARKETING/não casa com o
 * formato do envio — o envio revalida na hora H (gate TEMPLATE_INVALIDO),
 * esta é só a primeira linha. Tolerância POR CONEXÃO (mesma regra do
 * envio): uma conexão quebrada (WABA id inexistente/token sem permissão)
 * não bloqueia se OUTRA tem o template; TODAS quebradas → erro honesto de
 * reconexão. Falha de rede/429/5xx NÃO bloqueia (o gate do envio cobre). */
async function probeMarketingTemplate(
  tenantId: string,
  templateName: string,
  templateLanguage: string,
): Promise<void> {
  const connections = await prisma.whatsAppConnection.findMany({
    where: {
      tenantId,
      status: 'ACTIVE',
      OR: [{ tokenExpiresAt: null }, { tokenExpiresAt: { gt: new Date() } }],
    },
    orderBy: { createdAt: 'asc' },
    select: { businessAccountId: true, accessTokenEncrypted: true },
  });
  if (connections.length === 0) return;

  const authSecret = process.env.AUTH_SECRET;
  let tokenCount = 0;
  let brokenCount = 0;
  let validatedCount = 0;
  let invalidReason: string | null = null;
  for (const connection of connections) {
    const accessToken = authSecret
      ? decryptSecret(connection.accessTokenEncrypted, authSecret)
      : null;
    if (!accessToken) continue;
    tokenCount++;
    let templates;
    try {
      templates = await getMessageTemplates(connection.businessAccountId, accessToken);
    } catch (error) {
      if (error instanceof WhatsAppGraphApiError && isDefinitiveConnectionError(error)) {
        brokenCount++;
        continue;
      }
      if (error instanceof WhatsAppGraphApiError) {
        console.warn(
          `[campaigns] pré-validação do template '${templateName}' indisponível (${error.status}) — o envio revalida na hora H.`,
        );
        continue;
      }
      throw error;
    }
    validatedCount++;
    const match = templates.find(
      (template) => template.name === templateName && template.language === templateLanguage,
    );
    const validation = validateMarketingTemplate(match);
    if (validation.ok) return; // UMA conexão com template válido basta
    invalidReason = validation.reason;
  }

  if (tokenCount === 0) return; // sem token decriptável — o gate do envio cobre
  if (brokenCount === tokenCount) {
    throw new CampaignScheduleError(
      'A conexão do WhatsApp tem dados inválidos (ID da conta WhatsApp Business ou token). Reconecte o número em Integrações e tente de novo.',
    );
  }
  if (validatedCount > 0 && invalidReason !== null) {
    throw new CampaignScheduleError(`Template '${templateName}' inválido: ${invalidReason}`);
  }
}

/** Oferta de um Site do TENANT (anti-IDOR) — null quando a campanha vai
 * sem link. Snapshot dos campos para a campanha sobreviver ao site.
 * Reusada também pelo e-mail (mesma regra de posse). */
export async function resolveCampaignOffer(
  tenantId: string,
  offerId: string | null,
): Promise<{
  id: string;
  kind: string;
  name: string;
  url: string;
  imageUrl: string | null;
  priceLabel: string | null;
} | null> {
  if (!offerId) return null;
  const offer = await prisma.siteOffer.findFirst({
    where: { id: offerId, site: { tenantId } },
    select: { id: true, kind: true, name: true, url: true, imageUrl: true, priceLabel: true },
  });
  if (!offer) {
    throw new CampaignScheduleError('Oferta não encontrada. Escolha uma oferta da sua biblioteca.');
  }
  return offer;
}
/** Cota mensal unificada (e-mail + WhatsApp) — exportada para a lista
 * de campanhas exibir o consumo dos dois canais juntos. */
export async function getMonthlyQuota(tenantId: string): Promise<{ limit: number; used: number }> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { plan: { select: { limits: true } } },
  });
  if (!tenant) throw new Error('Tenant não encontrado.');
  const limits = (tenant.plan.limits ?? {}) as Record<string, unknown>;
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const [emailUsed, whatsappUsed] = await Promise.all([
    prisma.campaign.count({
      where: { tenantId, channel: 'EMAIL', sentAt: { gte: monthStart } },
    }),
    prisma.campaign.count({
      where: {
        tenantId,
        channel: 'WHATSAPP',
        status: { not: 'CANCELLED' },
        createdAt: { gte: monthStart },
      },
    }),
  ]);
  return { limit: readPlanLimit(limits, 'campaignsPerMonth'), used: emailUsed + whatsappUsed };
}

/**
 * Agenda uma campanha de WhatsApp. Lança CampaignScheduleError /
 * FixedWindowRateLimitError / CampaignMonthlyLimitError — a action
 * traduz. A contagem de opt-out/fora-da-janela NÃO bloqueia o
 * agendamento (o relatório explica); só zero contatos válidos bloqueia.
 */
export async function scheduleWhatsAppCampaign(
  tenantId: string,
  userId: string,
  input: ScheduleWhatsAppCampaignInput,
  now: Date = new Date(),
): Promise<ScheduleWhatsAppCampaignResult> {
  // 1. Rate limit (5/h) e cota mensal unificada — antes de qualquer escrita.
  await checkCampaignRateLimit(tenantId);
  const quota = await getMonthlyQuota(tenantId);
  if (quota.used >= quota.limit) throw new CampaignMonthlyLimitError(quota.limit);

  // 2. Data/hora: Brasília → UTC e janela +5min..+30d (validação real
  //    além do zod — o zod só confere o formato).
  const scheduledAt = brazilDateTimeToUtc(input.scheduleDate, input.scheduleTime);
  const ahead = scheduledAt.getTime() - now.getTime();
  if (ahead < MIN_SCHEDULE_AHEAD_MS) {
    throw new CampaignScheduleError('Agende para pelo menos 5 minutos no futuro.');
  }
  if (ahead > MAX_SCHEDULE_AHEAD_MS) {
    throw new CampaignScheduleError('Agende no máximo 30 dias à frente.');
  }

  // 3. Contatos: só ids DESTE tenant, com telefone. Ids alheios somem
  //    (anti-IDOR) — zero restantes é erro do formulário.
  const uniqueIds = [...new Set(input.contactIds)];
  const contacts = await prisma.contact.findMany({
    where: { tenantId, id: { in: uniqueIds }, phone: { not: null } },
    select: { id: true, phone: true },
  });
  if (contacts.length === 0) {
    throw new CampaignScheduleError(
      'Nenhum contato com WhatsApp válido na seleção. Escolha contatos com telefone.',
    );
  }

  // 4. Opt-out (por telefone hashado — filtro ANTES de criar linhas).
  const hashes = contacts.map((contact) => hashPhone(contact.phone as string));
  const optOutRows = await prisma.marketingOptOut.findMany({
    where: { tenantId, phoneHash: { in: hashes } },
    select: { phoneHash: true },
  });
  const optOutHashes = new Set(optOutRows.map((row) => row.phoneHash as string));
  const validContacts = contacts.filter(
    (contact) => !optOutHashes.has(hashPhone(contact.phone as string)),
  );
  if (validContacts.length === 0) {
    throw new CampaignScheduleError(
      'Todos os contatos selecionados pediram para sair das campanhas (opt-out).',
    );
  }

  // 5. Oferta: SiteOffer de um Site do TENANT — snapshot para a campanha.
  //    null = campanha sem link (o texto custom carrega a mensagem).
  const offer = await resolveCampaignOffer(tenantId, input.offerId);

  const templateName = input.templateName?.trim() || null;
  const templateLanguage = templateName ? (input.templateLanguage ?? 'pt_BR') : null;

  // Sem link, o texto é a mensagem inteira — texto em branco não envia.
  if (!input.content.trim()) {
    throw new CampaignScheduleError('Escreva o texto da mensagem da campanha.');
  }

  // 5b. Pré-validação do template na Meta (primeira linha — o gate do
  //     envio é a autoritativa).
  if (templateName) {
    await probeMarketingTemplate(tenantId, templateName, templateLanguage ?? 'pt_BR');
  }

  // 6. Transação: campanha SCHEDULED + recipients PENDING com consentimento
  //    (a digitação manual + o checkbox do dono preenchem consentedAt).
  const campaign = await prisma.$transaction(async (tx) => {
    const created = await tx.campaign.create({
      data: {
        tenantId,
        channel: 'WHATSAPP',
        content: input.content,
        status: 'SCHEDULED',
        scheduledAt,
        templateName,
        templateLanguage,
        // Snapshot da oferta — null em todos quando a campanha vai sem link.
        offerId: offer?.id ?? null,
        offerKind: offer?.kind ?? null,
        offerTitle: offer?.name ?? null,
        offerImageUrl: offer?.imageUrl ?? null,
        offerPriceLabel: offer?.priceLabel ?? null,
        offerUrl: offer?.url ?? null,
        sentBy: userId,
      },
      select: { id: true },
    });
    await tx.campaignRecipient.createMany({
      data: validContacts.map((contact) => ({
        campaignId: created.id,
        contactId: contact.id,
        // snapshot em dígitos puros (o envio re-normaliza na hora H).
        phone: normalizePhoneDigits(contact.phone as string),
        consentedAt: now,
      })),
    });
    return created;
  });

  // 7. Auditoria SEM PII (contagens e ids, nunca números/conteúdo).
  try {
    await prisma.auditLog.create({
      data: {
        action: 'campaign.schedule',
        tenantId,
        userId,
        metadata: {
          campaignId: campaign.id,
          channel: 'WHATSAPP',
          recipientCount: validContacts.length,
          optedOutCount: optOutHashes.size,
          template: templateName !== null,
        },
      },
    });
  } catch (error) {
    console.warn('[campaigns] falha ao auditar agendamento:', error);
  }

  // 8. Delayed job BullMQ — falha ao enfileirar NÃO cancela o agendamento:
  //    o sweep recorrente (60s) enfileira quando vencer.
  const enqueued = await scheduleCampaignJob(campaign.id, scheduledAt);
  if (!enqueued) {
    console.warn(
      `[campaigns] job da campanha ${campaign.id} não enfileirado — o sweep de 60s assume.`,
    );
  }

  // Janela de 24h para o resumo (exibição — o envio recalcula na hora H).
  const windowCount = templateName
    ? validContacts.length
    : (
        await loadWindowMap(
          tenantId,
          validContacts.map((contact) => contact.id),
          now,
        )
      ).size;

  return {
    campaignId: campaign.id,
    scheduledAt,
    recipientCount: validContacts.length,
    optedOutCount: optOutHashes.size,
    windowCount,
  };
}

export type UpdateWhatsAppCampaignInput = {
  /** null = remover o link (campanha passa a ser só texto). */
  offerId: string | null;
  content: string;
  templateName?: string | undefined;
  templateLanguage?: string | undefined;
  scheduleDate: string; // 'YYYY-MM-DD'
  scheduleTime: string; // 'HH:MM'
};

export type UpdateWhatsAppCampaignResult = {
  campaignId: string;
  scheduledAt: Date;
};

/**
 * Edita uma campanha de WhatsApp AGENDADA do tenant: troca/remove o
 * link, o texto, o template e o horário. Regras:
 *   - só SCHEDULED (em envio/concluída/cancelada não muda — mensagem
 *     honesta; a cota NÃO é re-contada: já foi reservada no agendamento);
 *   - janela de horário revalidada (+5min..+30d em Brasília);
 *   - oferta revalidada contra o tenant (anti-IDOR); snapshot novo;
 *   - template re-pré-validado na Meta (mesma helper do agendamento);
 *   - delayed job removido e re-enfileirado no novo horário (best-effort
 *     como no agendamento — o sweep cobre);
 *   - audit SEM PII (só o id).
 */
export async function updateWhatsAppCampaign(
  tenantId: string,
  userId: string,
  campaignId: string,
  input: UpdateWhatsAppCampaignInput,
  now: Date = new Date(),
): Promise<UpdateWhatsAppCampaignResult> {
  // 1. Data/hora: Brasília → UTC e janela +5min..+30d.
  const scheduledAt = brazilDateTimeToUtc(input.scheduleDate, input.scheduleTime);
  const ahead = scheduledAt.getTime() - now.getTime();
  if (ahead < MIN_SCHEDULE_AHEAD_MS) {
    throw new CampaignScheduleError('Agende para pelo menos 5 minutos no futuro.');
  }
  if (ahead > MAX_SCHEDULE_AHEAD_MS) {
    throw new CampaignScheduleError('Agende no máximo 30 dias à frente.');
  }

  // 2. Só campanha AGENDADA do tenant pode mudar.
  const current = await prisma.campaign.findFirst({
    where: { id: campaignId, tenantId, channel: 'WHATSAPP' },
    select: { status: true },
  });
  if (!current) throw new CampaignScheduleError('Campanha não encontrada.');
  if (current.status !== 'SCHEDULED') {
    throw new CampaignScheduleError(
      current.status === 'CANCELLED'
        ? 'Esta campanha foi cancelada e não pode ser editada.'
        : 'A campanha já começou a ser enviada e não pode mais ser editada.',
    );
  }

  // 3. Oferta nova (tenant-scoped) e texto — sem link, só o texto.
  const offer = await resolveCampaignOffer(tenantId, input.offerId);
  if (!input.content.trim()) {
    throw new CampaignScheduleError('Escreva o texto da mensagem da campanha.');
  }
  const templateName = input.templateName?.trim() || null;
  const templateLanguage = templateName ? (input.templateLanguage ?? 'pt_BR') : null;
  if (templateName) {
    await probeMarketingTemplate(tenantId, templateName, templateLanguage ?? 'pt_BR');
  }

  // 4. Atualização atômica: a condição status='SCHEDULED' decide a corrida
  //    com o claim do envio (quem perdeu não desfaz nada).
  const updated = await prisma.campaign.updateMany({
    where: { id: campaignId, tenantId, status: 'SCHEDULED' },
    data: {
      content: input.content,
      scheduledAt,
      templateName,
      templateLanguage,
      offerId: offer?.id ?? null,
      offerKind: offer?.kind ?? null,
      offerTitle: offer?.name ?? null,
      offerImageUrl: offer?.imageUrl ?? null,
      offerPriceLabel: offer?.priceLabel ?? null,
      offerUrl: offer?.url ?? null,
    },
  });
  if (updated.count === 0) {
    throw new CampaignScheduleError(
      'A campanha começou a ser enviada e não pode mais ser editada.',
    );
  }

  // 5. Job no novo horário (best-effort — o sweep cobre a falha).
  await removeCampaignJob(campaignId);
  const enqueued = await scheduleCampaignJob(campaignId, scheduledAt);
  if (!enqueued) {
    console.warn(
      `[campaigns] job da campanha ${campaignId} não re-enfileirado — o sweep de 60s assume.`,
    );
  }

  try {
    await prisma.auditLog.create({
      data: { action: 'campaign.update', tenantId, userId, metadata: { campaignId } },
    });
  } catch (error) {
    console.warn('[campaigns] falha ao auditar edição:', error);
  }

  return { campaignId, scheduledAt };
}

export type CancelCampaignResult = { ok: boolean; message: string };

/**
 * Cancela uma campanha AGENDADA do tenant (atômico: SCHEDULED → CANCELLED
 * decide a corrida com o claim do envio — quem perdeu não desfaz nada).
 * Remove o delayed job (best-effort) e audita. Campanha em envio/concluída
 * não pode ser cancelada — mensagem honesta.
 */
export async function cancelWhatsAppCampaign(
  tenantId: string,
  userId: string,
  campaignId: string,
): Promise<CancelCampaignResult> {
  const cancelled = await prisma.campaign.updateMany({
    where: { id: campaignId, tenantId, channel: 'WHATSAPP', status: 'SCHEDULED' },
    data: { status: 'CANCELLED' },
  });
  if (cancelled.count === 0) {
    const current = await prisma.campaign.findFirst({
      where: { id: campaignId, tenantId },
      select: { status: true },
    });
    if (!current) return { ok: false, message: 'Campanha não encontrada.' };
    return {
      ok: false,
      message:
        current.status === 'SENDING' || current.status === 'SENT'
          ? 'A campanha já começou a ser enviada e não pode mais ser cancelada.'
          : 'Esta campanha não está mais agendada.',
    };
  }

  await removeCampaignJob(campaignId);
  try {
    await prisma.auditLog.create({
      data: { action: 'campaign.cancel', tenantId, userId, metadata: { campaignId } },
    });
  } catch (error) {
    console.warn('[campaigns] falha ao auditar cancelamento:', error);
  }
  return { ok: true, message: 'Campanha cancelada.' };
}

export type RetryCampaignResult = { ok: boolean; message: string };

/**
 * Reenfileira uma campanha de WhatsApp que FALHOU (retomada segura):
 * FAILED → SCHEDULED (o claim do envio aceita — o scheduledAt original já
 * venceu) e destinatários FAILED → PENDING com erro limpo (checkpoint do
 * retry: quem já foi SENT/OPTED_OUT NÃO é tocado — nunca reenviar para
 * quem recebeu ou pediu saída). A cota NÃO é recontada (já foi reservada
 * no agendamento). O job entra na fila agora; falha ao enfileirar é
 * coberta pelo sweep de 60s (a campanha volta a ser SCHEDULED vencida).
 */
export async function retryWhatsAppCampaign(
  tenantId: string,
  userId: string,
  campaignId: string,
): Promise<RetryCampaignResult> {
  const current = await prisma.campaign.findFirst({
    where: { id: campaignId, tenantId, channel: 'WHATSAPP' },
    select: { status: true },
  });
  if (!current) return { ok: false, message: 'Campanha não encontrada.' };
  if (current.status !== 'FAILED') {
    if (current.status === 'SENT') {
      return { ok: false, message: 'A campanha já foi enviada e não pode ser reprocessada.' };
    }
    if (current.status === 'CANCELLED') {
      return { ok: false, message: 'A campanha foi cancelada e não pode ser reprocessada.' };
    }
    return {
      ok: false,
      message:
        current.status === 'SENDING'
          ? 'A campanha ainda está sendo enviada.'
          : 'Esta campanha não está com falha.',
    };
  }

  // Atômico: a condição status='FAILED' decide a corrida com outro retry.
  const [campaignUpdate, recipientUpdate] = await prisma.$transaction([
    prisma.campaign.updateMany({
      where: { id: campaignId, tenantId, status: 'FAILED' },
      data: { status: 'SCHEDULED' },
    }),
    prisma.campaignRecipient.updateMany({
      where: { campaignId, status: 'FAILED' },
      data: { status: 'PENDING', error: null },
    }),
  ]);
  if (campaignUpdate.count === 0) {
    return { ok: false, message: 'A campanha mudou de estado — recarregue a página.' };
  }

  // O BullMQ faz dedupe por jobId: se o job ORIGINAL da campanha ainda
  // existe (concluído/falho — removeOnComplete mantém os últimos), o
  // add devolve o job antigo e NÃO cria outro — o retry ficaria
  // enfileirado para sempre (incidente real: retry das 23:02 UTC de
  // 22/out nunca processou). Remove antes (best-effort): job ATIVO não é
  // removido e o dedupe absorve a corrida.
  await removeCampaignJob(campaignId);
  const enqueued = await enqueueCampaignNow(campaignId);
  if (!enqueued) {
    console.warn(
      `[campaigns] job de retry da campanha ${campaignId} não enfileirado — o sweep de 60s assume.`,
    );
  }

  try {
    await prisma.auditLog.create({
      data: {
        action: 'campaign.retry',
        tenantId,
        userId,
        metadata: { campaignId, resetRecipients: recipientUpdate.count },
      },
    });
  } catch (error) {
    console.warn('[campaigns] falha ao auditar retry:', error);
  }

  const reset = recipientUpdate.count;
  return {
    ok: true,
    message:
      reset > 0
        ? `Campanha reenfileirada: ${reset} destinatário(s) voltaram à fila de envio.`
        : 'Campanha reenfileirada — nenhum destinatário pendente de envio.',
  };
}

export type CampaignReportRow = {
  id: string;
  name: string | null;
  phone: string | null;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'OPTED_OUT';
  error: string | null;
  sentAt: string | null;
};

export type CampaignReport = {
  id: string;
  status: string;
  channel: string;
  scheduledAt: string | null;
  sentAt: string | null;
  content: string;
  templateName: string | null;
  offerTitle: string | null;
  offerPriceLabel: string | null;
  offerUrl: string | null;
  counts: { sent: number; failed: number; optedOut: number; pending: number };
  rows: CampaignReportRow[];
};

/**
 * Relatório de UMA campanha do tenant (anti-IDOR): cabeçalho + contadores
 * + recipients com nome do contato e motivo traduzido (os labels ficam na
 * UI — aqui só os códigos). Serializado (datas string) para o server
 * component.
 */
export async function getCampaignReport(
  tenantId: string,
  campaignId: string,
): Promise<CampaignReport | null> {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, tenantId },
    select: {
      id: true,
      status: true,
      channel: true,
      scheduledAt: true,
      sentAt: true,
      content: true,
      templateName: true,
      offerTitle: true,
      offerPriceLabel: true,
      offerUrl: true,
      recipients: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          status: true,
          error: true,
          sentAt: true,
          phone: true,
          contact: { select: { name: true } },
        },
      },
    },
  });
  if (!campaign) return null;

  const counts = { sent: 0, failed: 0, optedOut: 0, pending: 0 };
  const rows: CampaignReportRow[] = campaign.recipients.map((recipient) => {
    if (recipient.status === 'SENT') counts.sent++;
    else if (recipient.status === 'FAILED') counts.failed++;
    else if (recipient.status === 'OPTED_OUT') counts.optedOut++;
    else counts.pending++;
    return {
      id: recipient.id,
      name: recipient.contact?.name ?? null,
      phone: recipient.phone,
      status: recipient.status,
      error: recipient.error,
      sentAt: recipient.sentAt?.toISOString() ?? null,
    };
  });

  return {
    id: campaign.id,
    status: campaign.status,
    channel: campaign.channel,
    scheduledAt: campaign.scheduledAt?.toISOString() ?? null,
    sentAt: campaign.sentAt?.toISOString() ?? null,
    content: campaign.content,
    templateName: campaign.templateName,
    offerTitle: campaign.offerTitle,
    offerPriceLabel: campaign.offerPriceLabel,
    offerUrl: campaign.offerUrl,
    counts,
    rows,
  };
}
