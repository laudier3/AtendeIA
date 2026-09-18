// Confirmação de e-mail no cadastro — o link expira em 24h.

import { renderButton, renderLayout, renderNote, renderParagraph } from './layout';

export interface VerifyEmailData {
  name: string;
  verifyLink: string;
}

export function renderVerifyEmail(data: VerifyEmailData): { subject: string; html: string } {
  const subject = 'Confirme seu e-mail na smartatende';
  const bodyHtml = [
    renderParagraph(`Olá, ${data.name}!`),
    renderParagraph(
      'Para ativar sua conta, confirme seu e-mail pelo botão abaixo. O link expira em 24 horas.',
    ),
    renderButton(data.verifyLink, 'Confirmar meu e-mail'),
    renderNote('Se você não criou uma conta na smartatende, ignore este e-mail.'),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
