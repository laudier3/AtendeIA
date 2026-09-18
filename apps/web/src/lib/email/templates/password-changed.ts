// Aviso de senha alterada (após reset concluído).

import { renderLayout, renderParagraph } from './layout';

export interface PasswordChangedData {
  name: string;
}

export function renderPasswordChangedEmail(data: PasswordChangedData): {
  subject: string;
  html: string;
} {
  const subject = 'Sua senha foi alterada — smartatende';
  const bodyHtml = [
    renderParagraph(`Olá, ${data.name}!`),
    renderParagraph(
      'Sua senha foi alterada com sucesso. Se não foi você, entre em contato com o suporte imediatamente.',
    ),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
