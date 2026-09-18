// ─── Núcleo compartilhado do envio ──────────────────────────────
// Usado pelo worker (BullMQ) E pelo fallback síncrono do EmailService —
// uma única implementação de SENT/FAILED/OPTED_OUT/EmailUsage.
// Sem server-only/next/*: roda dentro do bundle do worker.
//
// Segurança/LGPD: re-checa opt-out do destinatário ANTES do fetch
// (descadastro entre enfileirar e processar); o HTML só existe no payload
// efêmero do job — EmailLog nunca guarda conteúdo (spec §31).

import { prisma } from '@smartatende/database';
import { getMailerConfig, MailerNotConfiguredError } from '@/lib/email/config';
import { ResendApiError, sendViaResend } from '@/lib/email/mailer';
import type { EmailJobData } from '@/lib/email/queue';
import { emailHash } from '@/lib/email/tokens';
import { incrementEmailUsage } from '@/lib/email/usage';

/** Mensagem de erro segura para EmailLog.error — nunca payload/secrets. */
export function sanitizeEmailError(error: unknown): string {
  if (error instanceof ResendApiError || error instanceof MailerNotConfiguredError) {
    return error.message;
  }
  return 'Falha interna no envio do e-mail';
}

/** Marca FAILED (só se ainda PENDING — nunca desfaz um SENT). */
export async function markEmailFailed(
  emailLogId: string,
  errorMessage: string,
  recipientId?: string,
): Promise<void> {
  await prisma.emailLog.updateMany({
    where: { id: emailLogId, status: 'PENDING' },
    data: { status: 'FAILED', error: errorMessage },
  });
  if (recipientId) {
    await prisma.campaignRecipient
      .updateMany({
        where: { id: recipientId, status: 'PENDING' },
        data: { status: 'FAILED', error: errorMessage },
      })
      .catch(() => undefined);
  }
}

/**
 * Processa um EmailLog: re-checa opt-out, envia via Resend e grava o
 * desfecho. Idempotente: EmailLog fora de PENDING é pulado (um job tardio
 * de um fallback síncrono não reenvia o e-mail).
 */
export async function processEmailLog(job: EmailJobData): Promise<{ id: string }> {
  const log = await prisma.emailLog.findUnique({ where: { id: job.emailLogId } });
  if (!log) {
    throw new Error('EmailLog não encontrado');
  }
  if (log.status !== 'PENDING') {
    return { id: log.providerMessageId ?? `skip:${log.status.toLowerCase()}` };
  }

  // Toda tentativa conta: attemptCount reflete retries + falhas do ciclo
  // BullMQ, não só o envio concluído (spec §21).
  await prisma.emailLog.update({
    where: { id: log.id },
    data: { attemptCount: { increment: 1 } },
  });

  // Opt-out re-checado no processamento: descadastro registrado entre o
  // enfileiramento e o envio vence — e-mail não sai.
  if (job.recipientId && job.tenantId) {
    const optedOut = await prisma.marketingOptOut.findUnique({
      where: {
        tenantId_emailHash: { tenantId: job.tenantId, emailHash: emailHash(job.to) },
      },
    });
    if (optedOut) {
      await prisma.emailLog.update({
        where: { id: log.id },
        data: { status: 'OPTED_OUT' },
      });
      await prisma.campaignRecipient
        .update({ where: { id: job.recipientId }, data: { status: 'OPTED_OUT' } })
        .catch(() => undefined);
      return { id: 'opted-out' };
    }
  }

  const { apiKey, from } = getMailerConfig();
  const result = await sendViaResend({
    apiKey,
    from,
    to: job.to,
    subject: job.subject,
    html: job.html,
  });

  await prisma.emailLog.update({
    where: { id: log.id },
    data: {
      status: 'SENT',
      providerMessageId: result.id,
    },
  });

  if (job.recipientId) {
    await prisma.campaignRecipient
      .update({ where: { id: job.recipientId }, data: { status: 'SENT' } })
      .catch(() => undefined);
  }

  if (job.tenantId) {
    try {
      await incrementEmailUsage(job.tenantId);
    } catch (error) {
      // Contador é derivado (spec §35): falha aqui não desfaz o SENT.
      console.warn('[email] falha ao incrementar EmailUsage:', (error as Error).message);
    }
  }

  return result;
}
