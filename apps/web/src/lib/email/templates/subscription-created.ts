// Assinatura nova confirmada (checkout concluído).

import { renderLayout, renderParagraph } from './layout';

export interface SubscriptionCreatedData {
  companyName: string;
  planName: string;
}

export function renderSubscriptionCreatedEmail(data: SubscriptionCreatedData): {
  subject: string;
  html: string;
} {
  const subject = 'Assinatura confirmada — smartatende';
  const bodyHtml = [
    renderParagraph('Olá!'),
    renderParagraph(
      `Pagamento confirmado! A assinatura do plano ${data.planName} da ${data.companyName} está ativa.`,
    ),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
