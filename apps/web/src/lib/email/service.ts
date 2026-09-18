// ─── EmailService central (spec §14) ────────────────────────────
// Única porta de envio da aplicação: nunca espalhar fetch do Resend.
// `sendEmail` NUNCA lança — renderiza, grava EmailLog (sem HTML, LGPD)
// e enfileira; com a fila fora, o envio segue em fallback síncrono
// fire-and-forget. Um e-mail jamais derruba registro/login/webhook.

import 'server-only';

import { prisma } from '@smartatende/database';
import { isMailerConfigured } from '@/lib/email/config';
import { enqueueEmail, type EmailJobData } from '@/lib/email/queue';
import { markEmailFailed, processEmailLog, sanitizeEmailError } from '@/lib/email/sender';
import {
  EMAIL_TEMPLATE_TO_ENUM,
  renderEmailTemplate,
  type EmailTemplateKey,
  type TemplateDataMap,
} from '@/lib/email/templates';

export interface SendEmailParams<K extends EmailTemplateKey = EmailTemplateKey> {
  template: K;
  data: TemplateDataMap[K];
  to: string;
  tenantId?: string;
  userId?: string;
  recipientId?: string; // CampaignRecipient.id — e-mails de campanha
}

export async function sendEmail<K extends EmailTemplateKey>(
  params: SendEmailParams<K>,
): Promise<void> {
  const { template, to } = params;
  // Spreads condicionais: com exactOptionalPropertyTypes, campos opcionais
  // não aceitam `undefined` explícito.
  const tenantId = params.tenantId;
  const userId = params.userId;
  const recipientId = params.recipientId;

  try {
    const { subject, html } = renderEmailTemplate(template, params.data);

    if (!isMailerConfigured()) {
      // Degradação honesta: estado explícito em vez de envio às cegas.
      await prisma.emailLog.create({
        data: {
          template: EMAIL_TEMPLATE_TO_ENUM[template],
          to,
          subject,
          status: 'NOT_CONFIGURED',
          ...(tenantId ? { tenantId } : {}),
          ...(userId ? { userId } : {}),
        },
      });
      console.warn(
        `[email] mailer não configurado — "${template}" para ${to} ficou NOT_CONFIGURED`,
      );
      return;
    }

    const log = await prisma.emailLog.create({
      data: {
        template: EMAIL_TEMPLATE_TO_ENUM[template],
        to,
        subject,
        status: 'PENDING',
        ...(tenantId ? { tenantId } : {}),
        ...(userId ? { userId } : {}),
      },
    });

    const job: EmailJobData = {
      emailLogId: log.id,
      to,
      subject,
      html,
      template,
      ...(tenantId ? { tenantId } : {}),
      ...(userId ? { userId } : {}),
      ...(recipientId ? { recipientId } : {}),
    };

    const enqueued = await enqueueEmail(job);

    if (!enqueued) {
      // Fila fora do ar: mesmo núcleo do worker, em background. O sender
      // é idempotente, então um add tardio na fila não reenvia.
      void processEmailLog(job).catch((error: unknown) => {
        void markEmailFailed(log.id, sanitizeEmailError(error), recipientId);
      });
    }
  } catch (error) {
    // Nunca lança: falha vira log sanitizado e o fluxo chamador segue.
    console.error('[email] falha no envio:', sanitizeEmailError(error));
  }
}
