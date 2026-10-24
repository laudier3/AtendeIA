// ─── Registry de templates de e-mail ────────────────────────────
// Funções puras, sem Prisma (o enum EmailTemplate do banco é mapeado via
// literais abaixo; quem persiste o EmailLog recebe os literais prontos).
// Todo template devolve { subject, html } — o HTML completo com layout.

import { renderMarketingEmail, type MarketingEmailData } from './marketing';
import { renderPasswordChangedEmail, type PasswordChangedData } from './password-changed';
import { renderPasswordResetEmail, type PasswordResetData } from './password-reset';
import { renderPaymentFailedEmail, type PaymentFailedData } from './payment-failed';
import {
  renderSubscriptionCanceledEmail,
  type SubscriptionCanceledData,
} from './subscription-canceled';
import {
  renderSubscriptionCreatedEmail,
  type SubscriptionCreatedData,
} from './subscription-created';
import {
  renderSubscriptionRenewedEmail,
  type SubscriptionRenewedData,
} from './subscription-renewed';
import { renderVerifyEmail, type VerifyEmailData } from './verify-email';
import { renderWelcomeEmail, type WelcomeEmailData } from './welcome';
import { renderProfessionalInviteEmail, type ProfessionalInviteData } from './professional-invite';

export type { MarketingEmailData } from './marketing';
export type { PasswordChangedData } from './password-changed';
export type { PasswordResetData } from './password-reset';
export type { PaymentFailedData } from './payment-failed';
export type { SubscriptionCanceledData } from './subscription-canceled';
export type { SubscriptionCreatedData } from './subscription-created';
export type { SubscriptionRenewedData } from './subscription-renewed';
export type { VerifyEmailData } from './verify-email';
export type { WelcomeEmailData } from './welcome';
export type { ProfessionalInviteData } from './professional-invite';

/** Tipos de dado por chave de template. */
export interface TemplateDataMap {
  welcome: WelcomeEmailData;
  verifyEmail: VerifyEmailData;
  passwordReset: PasswordResetData;
  passwordChanged: PasswordChangedData;
  subscriptionCreated: SubscriptionCreatedData;
  subscriptionRenewed: SubscriptionRenewedData;
  subscriptionCanceled: SubscriptionCanceledData;
  paymentFailed: PaymentFailedData;
  marketing: MarketingEmailData;
  professionalInvite: ProfessionalInviteData;
}

export type EmailTemplateKey = keyof TemplateDataMap;

const RENDERERS: {
  [K in EmailTemplateKey]: (data: TemplateDataMap[K]) => { subject: string; html: string };
} = {
  welcome: renderWelcomeEmail,
  verifyEmail: renderVerifyEmail,
  passwordReset: renderPasswordResetEmail,
  passwordChanged: renderPasswordChangedEmail,
  subscriptionCreated: renderSubscriptionCreatedEmail,
  subscriptionRenewed: renderSubscriptionRenewedEmail,
  subscriptionCanceled: renderSubscriptionCanceledEmail,
  paymentFailed: renderPaymentFailedEmail,
  marketing: renderMarketingEmail,
  professionalInvite: renderProfessionalInviteEmail,
};

/** Renderiza um template pelo nome com os dados tipados da chave. */
export function renderEmailTemplate<K extends EmailTemplateKey>(
  template: K,
  data: TemplateDataMap[K],
): { subject: string; html: string } {
  return RENDERERS[template](data);
}

/**
 * Chave de template → enum EmailTemplate do Prisma (literais). Templates
 * ficam livres do Prisma; o EmailLog recebe `EMAIL_TEMPLATE_TO_ENUM[template]`.
 */
export const EMAIL_TEMPLATE_TO_ENUM = {
  welcome: 'WELCOME',
  verifyEmail: 'VERIFY_EMAIL',
  passwordReset: 'PASSWORD_RESET',
  passwordChanged: 'PASSWORD_CHANGED',
  subscriptionCreated: 'SUBSCRIPTION_CREATED',
  subscriptionRenewed: 'SUBSCRIPTION_RENEWED',
  subscriptionCanceled: 'SUBSCRIPTION_CANCELED',
  paymentFailed: 'PAYMENT_FAILED',
  marketing: 'MARKETING',
  professionalInvite: 'PROFESSIONAL_INVITE',
} as const;
