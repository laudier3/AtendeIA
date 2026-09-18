// Falha de pagamento (invoice payment_failed com transição de status).

import { renderButton, renderLayout, renderParagraph } from './layout';

export interface PaymentFailedData {
  companyName: string;
  planName: string;
  manageLink: string;
}

export function renderPaymentFailedEmail(data: PaymentFailedData): {
  subject: string;
  html: string;
} {
  const subject = 'Problema no pagamento — smartatende';
  const bodyHtml = [
    renderParagraph('Olá!'),
    renderParagraph(
      `Não conseguimos processar o pagamento do plano ${data.planName} da ${data.companyName}. Atualize a forma de pagamento para não perder o acesso.`,
    ),
    renderButton(data.manageLink, 'Gerenciar assinatura'),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
