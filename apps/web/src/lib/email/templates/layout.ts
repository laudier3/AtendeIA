// ─── Layout base dos e-mails (HTML inline, pt-BR) ────────────────
// Funções puras, sem Prisma/Next (importadas pelo bundle do worker).
// Todo dado dinâmico passa por escapeHtml — XSS nunca chega ao HTML.

/** Escapa texto para contexto HTML (e para atributos entre aspas). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface RenderLayoutOptions {
  title: string;
  bodyHtml: string;
  footerHtml?: string;
}

/** Moldura comum: faixa da marca, título, corpo e rodapé — tabela 600px. */
export function renderLayout({ title, bodyHtml, footerHtml }: RenderLayoutOptions): string {
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;">
      <tr>
        <td align="center" style="padding:24px 12px;">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
            <tr>
              <td style="background-color:#16a34a;border-radius:8px 8px 0 0;padding:24px 32px;">
                <span style="color:#ffffff;font-size:20px;font-weight:bold;font-family:Arial,Helvetica,sans-serif;">smartatende</span>
              </td>
            </tr>
            <tr>
              <td style="background-color:#ffffff;border-radius:0 0 8px 8px;padding:32px;">
                <h1 style="margin:0 0 16px;font-size:20px;line-height:1.4;color:#0f172a;font-family:Arial,Helvetica,sans-serif;">${escapeHtml(title)}</h1>
                ${bodyHtml}
              </td>
            </tr>
            <tr>
              <td style="padding:16px 32px;">
                <p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;font-family:Arial,Helvetica,sans-serif;">${footerHtml ?? 'Este é um e-mail transacional da smartatende.'}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;
}

/** Parágrafo padrão (texto escapado). */
export function renderParagraph(text: string): string {
  return `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155;font-family:Arial,Helvetica,sans-serif;">${escapeHtml(text)}</p>`;
}

/** Botão de ação primário (verde da marca). */
export function renderButton(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0;">
  <tr>
    <td style="background-color:#16a34a;border-radius:8px;">
      <a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 24px;color:#ffffff;font-size:15px;font-weight:bold;text-decoration:none;font-family:Arial,Helvetica,sans-serif;">${escapeHtml(label)}</a>
    </td>
  </tr>
</table>`;
}

/** Nota discreta (ex.: "se você não fez isto, ignore este e-mail"). */
export function renderNote(text: string): string {
  return `<p style="margin:0;font-size:13px;line-height:1.6;color:#64748b;font-family:Arial,Helvetica,sans-serif;">${escapeHtml(text)}</p>`;
}
