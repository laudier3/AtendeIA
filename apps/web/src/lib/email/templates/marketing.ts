// Campanha de marketing: conteúdo do tenant escapado (XSS), quebras de
// linha viram <br> e o rodapé carrega o link de descadastro do destinatário
// (LGPD §32 — opt-out por (tenant, email)). O bloco da oferta (link da
// biblioteca de sites) é opcional — tudo escapado, sem HTML do dono.

import { escapeHtml, renderLayout, renderParagraph } from './layout';

export interface MarketingEmailData {
  subject: string;
  content: string;
  optOutLink: string;
  /** Link da biblioteca (snapshot) — ausente = campanha sem link. */
  offer?: { title: string; url: string; priceLabel?: string | null } | undefined;
}

export function renderMarketingEmail(data: MarketingEmailData): { subject: string; html: string } {
  // Escapar ANTES de converter quebras: <br> é nosso, não do conteúdo.
  const contentHtml = escapeHtml(data.content).replace(/\n/g, '<br>');
  const offerHtml = data.offer
    ? [
        '<div style="margin:16px 0;padding:16px;border:1px solid #e2e8f0;border-radius:12px;background:#f8fafc;">',
        `<p style="margin:0 0 4px;font-size:15px;font-weight:700;line-height:1.5;color:#0f172a;font-family:Arial,Helvetica,sans-serif;">🔥 ${escapeHtml(data.offer.title)}</p>`,
        data.offer.priceLabel
          ? `<p style="margin:0 0 12px;font-size:15px;font-weight:600;line-height:1.5;color:#16a34a;font-family:Arial,Helvetica,sans-serif;">💰 ${escapeHtml(data.offer.priceLabel)}</p>`
          : '',
        `<p style="margin:0;"><a href="${escapeHtml(data.offer.url)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#16a34a;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;font-family:Arial,Helvetica,sans-serif;">👉 Acessar</a></p>`,
        '</div>',
      ].join('\n')
    : '';
  const bodyHtml = [
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155;font-family:Arial,Helvetica,sans-serif;">${contentHtml}</p>`,
    offerHtml,
    renderParagraph('Para deixar de receber nossos e-mails, clique no link de descadastro abaixo.'),
    `<p style="margin:0;font-size:13px;line-height:1.6;color:#64748b;font-family:Arial,Helvetica,sans-serif;"><a href="${escapeHtml(data.optOutLink)}" style="color:#16a34a;">Descadastrar deste tipo de e-mail</a></p>`,
  ]
    .filter(Boolean)
    .join('\n');
  return {
    subject: data.subject,
    html: renderLayout({ title: data.subject, bodyHtml }),
  };
}
