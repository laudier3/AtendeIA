// Renovação paga (mensalidade seguinte confirmada).

import { renderLayout, renderParagraph } from './layout';

export interface SubscriptionRenewedData {
  companyName: string;
  planName: string;
}

export function renderSubscriptionRenewedEmail(data: SubscriptionRenewedData): {
  subject: string;
  html: string;
} {
  const subject = 'Pagamento confirmado — smartatende';
  const bodyHtml = [
    renderParagraph('Olá!'),
    renderParagraph(
      `Recebemos o pagamento da mensalidade do plano ${data.planName} da ${data.companyName}. Sua assinatura segue ativa.`,
    ),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
