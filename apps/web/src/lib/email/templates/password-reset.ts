// Recuperação de senha — o link expira em 60 minutos.

import { renderButton, renderLayout, renderNote, renderParagraph } from './layout';

export interface PasswordResetData {
  name: string;
  resetLink: string;
}

export function renderPasswordResetEmail(data: PasswordResetData): {
  subject: string;
  html: string;
} {
  const subject = 'Recuperação de senha — smartatende';
  const bodyHtml = [
    renderParagraph(`Olá, ${data.name}!`),
    renderParagraph(
      'Recebemos um pedido de recuperação de senha para a sua conta. O link abaixo expira em 60 minutos.',
    ),
    renderButton(data.resetLink, 'Redefinir minha senha'),
    renderNote('Se você não pediu a recuperação, ignore este e-mail — sua senha continua a mesma.'),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
