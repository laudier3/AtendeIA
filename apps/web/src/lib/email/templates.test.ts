import { describe, expect, it } from 'vitest';

import {
  EMAIL_TEMPLATE_TO_ENUM,
  renderEmailTemplate,
  type TemplateDataMap,
} from '@/lib/email/templates';
import { renderMarketingEmail } from '@/lib/email/templates/marketing';

const DATA: TemplateDataMap = {
  welcome: { name: 'Maria', panelLink: 'http://localhost:3100/painel' },
  verifyEmail: {
    name: 'Maria',
    verifyLink: 'http://localhost:3100/api/auth/confirmar-email?token=x',
  },
  passwordReset: { name: 'Maria', resetLink: 'http://localhost:3100/redefinir-senha?token=x' },
  passwordChanged: { name: 'Maria' },
  subscriptionCreated: { companyName: 'Loja da Maria', planName: 'Pro' },
  subscriptionRenewed: { companyName: 'Loja da Maria', planName: 'Pro' },
  subscriptionCanceled: { companyName: 'Loja da Maria', planName: 'Pro' },
  paymentFailed: {
    companyName: 'Loja da Maria',
    planName: 'Pro',
    manageLink: 'http://localhost:3100/painel/planos',
  },
  marketing: {
    subject: 'Novidades de setembro',
    content: 'Linha um\nLinha dois',
    optOutLink: 'http://localhost:3100/api/descadastro?token=opt',
  },
  professionalInvite: {
    professionalName: 'Maria',
    companyName: 'Clínica Vida',
    inviteLink: 'http://localhost:3100/registrar?convite=token',
    linked: false,
  },
};

describe('templates de e-mail', () => {
  it.each(Object.keys(DATA) as (keyof TemplateDataMap)[])(
    'renderiza %s com subject e layout completo',
    (template) => {
      const { subject, html } = renderEmailTemplate(template, DATA[template]);
      expect(subject.length).toBeGreaterThan(0);
      expect(html).toContain('<!doctype html>');
      expect(html).toContain('smartatende');
    },
  );

  it('os 10 templates mapeiam para o enum do EmailLog', () => {
    expect(EMAIL_TEMPLATE_TO_ENUM).toEqual({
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
    });
  });

  it('welcome escapa o nome e usa o link do painel', () => {
    const { html } = renderEmailTemplate('welcome', {
      name: '<script>alert(1)</script>',
      panelLink: 'http://localhost:3100/painel',
    });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('href="http://localhost:3100/painel"');
  });

  it('verify-email carrega o link de confirmação escapado', () => {
    const { html } = renderEmailTemplate('verifyEmail', DATA.verifyEmail);
    expect(html).toContain('href="http://localhost:3100/api/auth/confirmar-email?token=x"');
    expect(html).toContain('24 horas');
  });

  it('password-reset avisa sobre o prazo de 60 minutos', () => {
    const { html } = renderEmailTemplate('passwordReset', DATA.passwordReset);
    expect(html).toContain('60 minutos');
    expect(html).toContain('href="http://localhost:3100/redefinir-senha?token=x"');
  });

  it('marketing escapa o conteúdo (XSS) e converte quebras em <br>', () => {
    const { html } = renderEmailTemplate('marketing', {
      subject: 'Campanha',
      content: '<img src=x onerror=alert(1)>\nSegunda linha',
      optOutLink: 'http://localhost:3100/api/descadastro?token=opt',
    });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('<br>Segunda linha');
    expect(html).toContain('href="http://localhost:3100/api/descadastro?token=opt"');
    expect(html).toContain('Descadastrar');
  });

  it('payment-failed aponta para o gerenciamento da assinatura', () => {
    const { html } = renderEmailTemplate('paymentFailed', DATA.paymentFailed);
    expect(html).toContain('href="http://localhost:3100/painel/planos"');
  });
});

describe('marketing com link da biblioteca (bloco da oferta)', () => {
  it('renderiza título, preço e link da oferta — tudo escapado', () => {
    const { html } = renderMarketingEmail({
      subject: 'Oferta',
      content: 'Confira!',
      optOutLink: 'http://localhost:3100/api/descadastro?token=opt',
      offer: {
        title: '<b>Tênis</b>',
        url: 'https://loja.invalid/p/1?utm=x&outro=y',
        priceLabel: 'R$ 199,90',
      },
    });
    expect(html).toContain('🔥 &lt;b&gt;Tênis&lt;/b&gt;');
    expect(html).toContain('💰 R$ 199,90');
    expect(html).toContain('href="https://loja.invalid/p/1?utm=x&amp;outro=y"');
    expect(html).toContain('👉 Acessar');
  });

  it('sem oferta (campanha sem link) o bloco não aparece', () => {
    const { html } = renderMarketingEmail({
      subject: 'Só texto',
      content: 'Sem link',
      optOutLink: 'http://localhost:3100/api/descadastro?token=opt',
    });
    expect(html).not.toContain('🔥');
    expect(html).not.toContain('Acessar');
  });

  it('oferta sem preço omite só a linha 💰', () => {
    const { html } = renderMarketingEmail({
      subject: 'Página',
      content: 'x',
      optOutLink: 'http://localhost:3100/api/descadastro?token=opt',
      offer: { title: 'Página de agendamento', url: 'https://site.invalid/agendar' },
    });
    expect(html).toContain('🔥 Página de agendamento');
    expect(html).not.toContain('💰');
    expect(html).toContain('👉 Acessar');
  });
});

describe('emojis, acentos e quebras de linha no marketing', () => {
  const base = {
    subject: 'Oferta de sexta 🎉 — até 50% OFF',
    content: 'Olá, cliente! 😍\nAproveite já: só até domingo ⏰',
    optOutLink: 'http://localhost:3100/api/descadastro?token=opt',
    offer: undefined as never,
  };

  it('emojis e acentos chegam intactos ao HTML (escapados só os caracteres HTML)', () => {
    const { html } = renderMarketingEmail(base);
    expect(html).toContain('Olá, cliente! 😍');
    expect(html).toContain('só até domingo ⏰');
    expect(html).toContain('<br>'); // quebra de linha vira <br>
    expect(html).toContain('Oferta de sexta 🎉 — até 50% OFF');
  });

  it('caracteres HTML do conteúdo continuam escapados mesmo junto de emoji', () => {
    const { html } = renderMarketingEmail({
      ...base,
      content: '<script>alert(1)</script> 🎉 & <b>negrito</b>',
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain(
      '&lt;script&gt;alert(1)&lt;/script&gt; 🎉 &amp; &lt;b&gt;negrito&lt;/b&gt;',
    );
  });
});
