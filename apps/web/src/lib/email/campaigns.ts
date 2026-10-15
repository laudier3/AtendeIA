// ─── Campanhas de marketing (Fase 8 — versão simples real) ───────
// Consentimento por destinatário (LGPD §12): a digitação manual + o
// checkbox do remetente preenchem consentedAt em cada linha. Opt-out
// persistente por (tenant, emailHash) — o descadastro do tenant A nunca
// bloqueia o tenant B (controle por controlador, spec §32). O token cru
// do link de descadastro só existe no payload efêmero do job; o banco
// guarda apenas o sha256 (spec §31). Segmentação/agendamento: Fase 9.

import 'server-only';

import { prisma } from '@smartatende/database';
import { getBaseUrl, isMailerConfigured, MailerNotConfiguredError } from '@/lib/email/config';
import { sendEmail } from '@/lib/email/service';
import { emailHash, generateEmailToken, hashToken } from '@/lib/email/tokens';
import { checkCampaignRateLimit } from '@/lib/rate-limit';
import { readPlanLimit } from '@/lib/plan-limits';

/** sha256 do e-mail normalizado (minúsculas) — chave de opt-out (LGPD). */
export const emailHashOf = emailHash;

/** Link de descadastro do destinatário (rota pública /api/descadastro). */
export function buildOptOutLink(token: string): string {
  return `${getBaseUrl()}/api/descadastro?token=${token}`;
}

/** Descadastro registrado para (tenant, e-mail)? */
export async function isOptedOut(tenantId: string, email: string): Promise<boolean> {
  const row = await prisma.marketingOptOut.findUnique({
    where: { tenantId_emailHash: { tenantId, emailHash: emailHash(email) } },
    select: { id: true },
  });
  return row !== null;
}

/** Limite mensal de campanhas do plano estourado (erro honesto, spec §40). */
export class CampaignMonthlyLimitError extends Error {
  constructor(limit: number) {
    super(
      `Limite mensal de campanhas atingido (${limit} por mês neste plano). Atualize o plano para enviar mais.`,
    );
    this.name = 'CampaignMonthlyLimitError';
  }
}

export type DispatchCampaignParams = {
  tenantId: string;
  userId: string;
  subject: string;
  content: string;
  /** E-mails já parseados/dedupados pela action (mín. 1, máx. 500). */
  emails: string[];
  ip: string;
  /** Link da biblioteca (SiteOffer do tenant, resolvido na action —
   * aqui só o snapshot). Ausente = campanha sem link. */
  offer?: {
    id: string;
    kind: string;
    title: string;
    url: string;
    imageUrl: string | null;
    priceLabel: string | null;
  } | null;
};

export type DispatchCampaignResult = { sent: number; optedOut: number };

/**
 * Dispara uma campanha. Ordem falha-fechada: mailer configurado → rate
 * limit (5/hora por tenant, spec §30) → limite mensal do plano → filtro
 * de opt-out → transação Campaign+Recipients → AuditLog `campaign.send`
 * (metadata SÓ com contagem — nunca e-mails/conteúdo) → sendEmail
 * MARKETING por destinatário válido (com recipientId e optOutLink).
 *
 * Lança MailerNotConfiguredError / FixedWindowRateLimitError /
 * CampaignMonthlyLimitError — a action traduz para mensagens honestas.
 * sendEmail nunca lança: um envio individual jamais derruba a campanha.
 */
export async function dispatchCampaign(
  params: DispatchCampaignParams,
): Promise<DispatchCampaignResult> {
  if (!isMailerConfigured()) throw new MailerNotConfiguredError();

  await checkCampaignRateLimit(params.tenantId);

  const tenant = await prisma.tenant.findUnique({
    where: { id: params.tenantId },
    select: { plan: { select: { limits: true } } },
  });
  if (!tenant) throw new Error('Tenant não encontrado.');

  // limits é Json no Prisma: cast antes do acesso (sem índice implícito).
  const limits = (tenant.plan.limits ?? {}) as Record<string, unknown>;
  const monthlyLimit = readPlanLimit(limits, 'campaignsPerMonth');
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const sentThisMonth = await prisma.campaign.count({
    where: { tenantId: params.tenantId, sentAt: { gte: monthStart } },
  });
  if (sentThisMonth >= monthlyLimit) throw new CampaignMonthlyLimitError(monthlyLimit);

  // Filtro de opt-out ANTES de criar qualquer linha (LGPD §32).
  const hashes = params.emails.map((email) => emailHash(email));
  const optOutRows = await prisma.marketingOptOut.findMany({
    where: { tenantId: params.tenantId, emailHash: { in: hashes } },
    select: { emailHash: true },
  });
  const optOutHashes = new Set(optOutRows.map((row) => row.emailHash));

  const validEmails = params.emails.filter((email) => !optOutHashes.has(emailHash(email)));
  if (validEmails.length === 0) {
    // Nada a enviar: não cria campanha (não consome a cota mensal).
    return { sent: 0, optedOut: params.emails.length };
  }

  // Token cru por destinatário fica SÓ em memória (o hash vai ao banco).
  const rawTokens = new Map<string, string>();
  const pairs = validEmails.map((email) => {
    const token = generateEmailToken();
    rawTokens.set(email, token);
    return { email, tokenHash: hashToken(token) };
  });

  const { recipients } = await prisma.$transaction(async (tx) => {
    const campaign = await tx.campaign.create({
      data: {
        tenantId: params.tenantId,
        subject: params.subject,
        content: params.content,
        status: 'SENT',
        sentAt: now,
        sentBy: params.userId,
        // Snapshot do link da biblioteca (null = campanha sem link).
        offerId: params.offer?.id ?? null,
        offerKind: params.offer?.kind ?? null,
        offerTitle: params.offer?.title ?? null,
        offerImageUrl: params.offer?.imageUrl ?? null,
        offerPriceLabel: params.offer?.priceLabel ?? null,
        offerUrl: params.offer?.url ?? null,
      },
    });
    const created = await Promise.all(
      pairs.map((pair) =>
        tx.campaignRecipient.create({
          data: {
            campaignId: campaign.id,
            email: pair.email,
            consentedAt: now,
            optOutTokenHash: pair.tokenHash,
            status: 'PENDING',
          },
        }),
      ),
    );
    return { campaign, recipients: created };
  });

  // Metadata sem PII: só a contagem (spec §31 — nunca e-mails/conteúdo).
  await prisma.auditLog.create({
    data: {
      action: 'campaign.send',
      tenantId: params.tenantId,
      userId: params.userId,
      ip: params.ip,
      metadata: { recipientCount: recipients.length },
    },
  });

  await Promise.all(
    recipients.map((recipient, index) => {
      // Promise.all preserva a ordem: pairs[index] é o par deste recipient
      // (o campo email ficou nullable no schema por causa do WhatsApp).
      const email = pairs[index]?.email ?? recipient.email ?? '';
      return sendEmail({
        template: 'marketing',
        data: {
          subject: params.subject,
          content: params.content,
          optOutLink: buildOptOutLink(rawTokens.get(email) ?? ''),
          offer: params.offer
            ? {
                title: params.offer.title,
                url: params.offer.url,
                priceLabel: params.offer.priceLabel,
              }
            : undefined,
        },
        to: email,
        tenantId: params.tenantId,
        userId: params.userId,
        recipientId: recipient.id,
      });
    }),
  );

  return { sent: recipients.length, optedOut: params.emails.length - recipients.length };
}
