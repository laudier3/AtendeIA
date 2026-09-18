// ─── Configuração do serviço de e-mail (Resend) ──────────────────
// Sem `server-only`: também é importado pelo bundle do worker.
//
// Degradação honesta (padrão do projeto): o mailer só opera com
// RESEND_API_KEY E RESEND_FROM juntos. Na ausência de qualquer um,
// `isMailerConfigured()` é falso e os fluxos degradam de forma explícita
// (cadastro sem gate, estados "não configurado" nas páginas de recuperação).

/** Lançada quando o envio é pedido sem o mailer configurado (falha-fechada). */
export class MailerNotConfiguredError extends Error {
  constructor() {
    super('Serviço de e-mail não configurado (RESEND_API_KEY e RESEND_FROM ausentes)');
    this.name = 'MailerNotConfiguredError';
  }
}

/** Gate dos fluxos de e-mail: chave E remetente (trim) configurados. */
export function isMailerConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM?.trim());
}

/** Config do remetente; lança MailerNotConfiguredError se faltar algo. */
export function getMailerConfig(): { apiKey: string; from: string } {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM?.trim();
  if (!apiKey || !from) {
    throw new MailerNotConfiguredError();
  }
  return { apiKey, from };
}

/** URL pública da aplicação (para links de confirmação/reset nos e-mails). */
export function getBaseUrl(): string {
  const base = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || '';
  return base.replace(/\/+$/, '');
}
