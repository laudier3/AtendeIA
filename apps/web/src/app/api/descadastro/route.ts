import { NextResponse } from 'next/server';
import { prisma } from '@smartatende/database';

import { emailHash, hashToken } from '@/lib/email/tokens';

/**
 * Descadastro de marketing (Fase 8, LGPD §32): GET público com o token do
 * link de cada e-mail. Registra o opt-out por (tenant, emailHash) — o
 * descadastro do tenant A nunca bloqueia o tenant B — e marca os
 * destinatários PENDING daquele e-mail como OPTED_OUT. Idempotente:
 * reabrir o link confirma de novo sem efeito extra. Auditoria sem PII
 * (só o tenantId, spec §31).
 *
 * NextResponse.redirect (e não redirect()): a resposta HTTP é o contrato
 * desta rota (mesmo padrão de /api/auth/confirmar-email).
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const token = searchParams.get('token') ?? '';
  const redirectTo = (status: 'ok' | 'invalido') =>
    NextResponse.redirect(new URL(`/descadastro-confirmado?status=${status}`, request.url));

  if (!token) return redirectTo('invalido');

  // O tenant vive na campanha (CampaignRecipient não tem tenantId próprio).
  const recipient = await prisma.campaignRecipient.findUnique({
    where: { optOutTokenHash: hashToken(token) },
    select: { id: true, email: true, campaign: { select: { tenantId: true } } },
  });
  if (!recipient || !recipient.email) return redirectTo('invalido');
  const tenantId = recipient.campaign.tenantId;
  // Cópia local: o narrowing não atravessa o callback da transação.
  const email = recipient.email;

  await prisma.$transaction(async (tx) => {
    await tx.marketingOptOut.upsert({
      where: {
        tenantId_emailHash: { tenantId, emailHash: emailHash(email) },
      },
      update: {},
      create: { tenantId, emailHash: emailHash(email) },
    });
    await tx.campaignRecipient.updateMany({
      where: { id: recipient.id, status: 'PENDING' },
      data: { status: 'OPTED_OUT' },
    });
    // Sem PII: o e-mail não aparece na trilha (spec §31).
    await tx.auditLog.create({
      data: { action: 'marketing.optout', tenantId },
    });
  });

  return redirectTo('ok');
}
