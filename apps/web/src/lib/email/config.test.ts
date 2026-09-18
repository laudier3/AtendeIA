import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  getBaseUrl,
  getMailerConfig,
  isMailerConfigured,
  MailerNotConfiguredError,
} from '@/lib/email/config';

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;
  delete process.env.APP_URL;
  delete process.env.NEXT_PUBLIC_APP_URL;
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('isMailerConfigured', () => {
  it('é true só com chave E remetente juntos', () => {
    process.env.RESEND_API_KEY = 're_teste';
    process.env.RESEND_FROM = 'smartatende <no-reply@exemplo.com>';
    expect(isMailerConfigured()).toBe(true);
  });

  it('é false sem chave, sem remetente ou com remetente em branco', () => {
    expect(isMailerConfigured()).toBe(false);

    process.env.RESEND_API_KEY = 're_teste';
    expect(isMailerConfigured()).toBe(false);

    delete process.env.RESEND_API_KEY;
    process.env.RESEND_FROM = 'smartatende <no-reply@exemplo.com>';
    expect(isMailerConfigured()).toBe(false);

    process.env.RESEND_API_KEY = 're_teste';
    process.env.RESEND_FROM = '   ';
    expect(isMailerConfigured()).toBe(false);
  });
});

describe('getMailerConfig', () => {
  it('devolve chave e remetente (trim no remetente)', () => {
    process.env.RESEND_API_KEY = 're_teste';
    process.env.RESEND_FROM = '  smartatende <no-reply@exemplo.com>  ';
    expect(getMailerConfig()).toEqual({
      apiKey: 're_teste',
      from: 'smartatende <no-reply@exemplo.com>',
    });
  });

  it('lança MailerNotConfiguredError quando falta chave ou remetente', () => {
    expect(() => getMailerConfig()).toThrow(MailerNotConfiguredError);
    process.env.RESEND_API_KEY = 're_teste';
    expect(() => getMailerConfig()).toThrow(MailerNotConfiguredError);
  });
});

describe('getBaseUrl', () => {
  it('usa APP_URL e remove barras finais', () => {
    process.env.APP_URL = 'http://localhost:3100/';
    expect(getBaseUrl()).toBe('http://localhost:3100');
  });

  it('cai para NEXT_PUBLIC_APP_URL quando APP_URL ausente', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://smartatende.example.com';
    expect(getBaseUrl()).toBe('https://smartatende.example.com');
  });

  it('devolve string vazia sem nenhuma URL', () => {
    expect(getBaseUrl()).toBe('');
  });
});
