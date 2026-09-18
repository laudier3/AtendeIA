// Assinatura cancelada (fim do período pago).

import { renderLayout, renderParagraph } from './layout';

export interface SubscriptionCanceledData {
  companyName: string;
  planName: string;
}

export function renderSubscriptionCanceledEmail(data: SubscriptionCanceledData): {
  subject: string;
  html: string;
} {
  const subject = 'Assinatura cancelada — smartatende';
  const bodyHtml = [
    renderParagraph('Olá!'),
    renderParagraph(
      `A assinatura do plano ${data.planName} da ${data.companyName} foi cancelada. Até o fim do período já pago, você continua com acesso ao painel.`,
    ),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
