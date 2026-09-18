// Boas-vindas ao cadastro (spec §14 — template Welcome).

import { renderButton, renderLayout, renderParagraph } from './layout';

export interface WelcomeEmailData {
  name: string;
  panelLink: string;
}

export function renderWelcomeEmail(data: WelcomeEmailData): { subject: string; html: string } {
  const subject = 'Bem-vindo(a) à smartatende!';
  const bodyHtml = [
    renderParagraph(`Olá, ${data.name}! 👋`),
    renderParagraph(
      'Sua conta foi criada com sucesso. Configure seu atendimento automático via WhatsApp e comece a responder seus clientes em segundos.',
    ),
    renderButton(data.panelLink, 'Acessar meu painel'),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
