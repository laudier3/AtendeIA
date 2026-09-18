// Campanha de marketing: conteúdo do tenant escapado (XSS), quebras de
// linha viram <br> e o rodapé carrega o link de descadastro do destinatário
// (LGPD §32 — opt-out por (tenant, email)).

import { escapeHtml, renderLayout, renderParagraph } from './layout';

export interface MarketingEmailData {
  subject: string;
  content: string;
  optOutLink: string;
}

export function renderMarketingEmail(data: MarketingEmailData): { subject: string; html: string } {
  // Escapar ANTES de converter quebras: <br> é nosso, não do conteúdo.
  const contentHtml = escapeHtml(data.content).replace(/\n/g, '<br>');
  const bodyHtml = [
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155;font-family:Arial,Helvetica,sans-serif;">${contentHtml}</p>`,
    renderParagraph('Para deixar de receber nossos e-mails, clique no link de descadastro abaixo.'),
    `<p style="margin:0;font-size:13px;line-height:1.6;color:#64748b;font-family:Arial,Helvetica,sans-serif;"><a href="${escapeHtml(data.optOutLink)}" style="color:#2563eb;">Descadastrar deste tipo de e-mail</a></p>`,
  ].join('\n');
  return {
    subject: data.subject,
    html: renderLayout({ title: data.subject, bodyHtml }),
  };
}
