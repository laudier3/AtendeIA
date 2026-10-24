// Convite de acesso do profissional ao painel individual (/profissional).
// Dois formatos: convite com link (7 dias) e aviso de vínculo direto
// (conta já existente — o profissional só entra com o login atual).

import { renderButton, renderLayout, renderNote, renderParagraph } from './layout';

export interface ProfessionalInviteData {
  /** Nome do profissional (como cadastrado na agenda). */
  professionalName: string;
  /** Nome da empresa que convida. */
  companyName: string;
  /** Link de ativação — ausente quando o acesso foi vinculado direto. */
  inviteLink?: string;
  /** true = conta já vinculada (sem cadastro novo). */
  linked: boolean;
}

export function renderProfessionalInviteEmail(data: ProfessionalInviteData): {
  subject: string;
  html: string;
} {
  const subject = data.linked
    ? 'Seu acesso profissional na smartatende'
    : `Convite: agenda de ${data.companyName}`;

  const bodyHtml = [
    renderParagraph(`Olá, ${data.professionalName}!`),
    data.linked
      ? renderParagraph(
          `A empresa ${data.companyName} liberou seu acesso à área do profissional na smartatende. Entre com a sua conta de sempre para ver a sua agenda.`,
        )
      : renderParagraph(
          `A empresa ${data.companyName} convidou você para acompanhar a sua agenda de atendimentos na smartatende. Ative o seu acesso pelo botão abaixo — o convite vale por 7 dias.`,
        ),
    ...(data.inviteLink ? [renderButton(data.inviteLink, 'Ativar meu acesso')] : []),
    renderNote(
      data.linked
        ? 'Se você não esperava este acesso, avise a empresa que o convidou.'
        : 'Se você não reconhece este convite, ignore este e-mail — o link não será usado.',
    ),
  ].join('\n');
  return { subject, html: renderLayout({ title: subject, bodyHtml }) };
}
