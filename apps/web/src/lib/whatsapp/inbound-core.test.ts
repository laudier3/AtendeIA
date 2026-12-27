/**
 * Unit do parsing do webhook da Meta — payloads de exemplo reais
 * (Cloud API), sem DB nem rede.
 */
import { describe, expect, it } from 'vitest';

import {
  extractInboundMessages,
  extractInboundStatuses,
  placeholderBodyForType,
  previewFromBody,
} from './inbound-core';

const PHONE_NUMBER_ID = '101010';

function metaPayload(value: Record<string, unknown>): unknown {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: 'entry-1', changes: [{ field: 'messages', value }] }],
  };
}

function textValue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '5511999999999', phone_number_id: PHONE_NUMBER_ID },
    contacts: [{ profile: { name: 'Maria Cliente' }, wa_id: '5511987654321' }],
    messages: [
      {
        from: '5511987654321',
        id: 'wamid.HBgNNT...',
        timestamp: '1700000000',
        type: 'text',
        text: { body: 'Olá, quero um orçamento' },
      },
    ],
    ...overrides,
  };
}

describe('extractInboundMessages', () => {
  it('extrai mensagem de texto do phoneNumberId correto', () => {
    const messages = extractInboundMessages(metaPayload(textValue()), PHONE_NUMBER_ID);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toEqual({
      messageId: 'wamid.HBgNNT...',
      from: '5511987654321',
      type: 'text',
      body: 'Olá, quero um orçamento',
      mediaId: null,
      contactName: 'Maria Cliente',
      isText: true,
    });
  });

  it('descarta mudanças de outro phoneNumberId', () => {
    const messages = extractInboundMessages(metaPayload(textValue()), 'outro-numero');
    expect(messages).toEqual([]);
  });

  it('ignora statuses (entregas/leituras não viram mensagem)', () => {
    const value = textValue();
    (value.messages as unknown[]).length = 0;
    value['statuses'] = [
      { id: 'wamid.status.1', status: 'delivered' },
      { id: 'wamid.status.2', status: 'read' },
    ];
    expect(extractInboundMessages(metaPayload(value), PHONE_NUMBER_ID)).toEqual([]);
  });

  it('vira placeholder honesto para tipos não-texto (sem corpo)', () => {
    const value = textValue();
    (value.messages as unknown[])[0] = {
      from: '5511987654321',
      id: 'wamid.image.1',
      type: 'image',
      image: { id: 'img-1' },
    };
    const messages = extractInboundMessages(metaPayload(value), PHONE_NUMBER_ID);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.isText).toBe(false);
    expect(messages[0]?.body).toBe(placeholderBodyForType('image'));
  });

  it('usa o nome do perfil pelo wa_id e cai para o número quando ausente', () => {
    const value = textValue();
    value['contacts'] = [
      { profile: { name: 'Outra Pessoa' }, wa_id: '5511000000000' },
      { profile: { name: 'Maria Cliente' }, wa_id: '5511987654321' },
    ];
    expect(extractInboundMessages(metaPayload(value), PHONE_NUMBER_ID)[0]?.contactName).toBe(
      'Maria Cliente',
    );

    const semContatos = textValue();
    delete semContatos['contacts'];
    expect(extractInboundMessages(metaPayload(semContatos), PHONE_NUMBER_ID)[0]?.contactName).toBe(
      '5511987654321',
    );
  });

  it('payload malformado nunca lança — devolve []', () => {
    expect(extractInboundMessages(null, PHONE_NUMBER_ID)).toEqual([]);
    expect(extractInboundMessages('texto', PHONE_NUMBER_ID)).toEqual([]);
    expect(extractInboundMessages({}, PHONE_NUMBER_ID)).toEqual([]);
    expect(extractInboundMessages({ entry: 'não-array' }, PHONE_NUMBER_ID)).toEqual([]);
    expect(
      extractInboundMessages(metaPayload({ messages: [{ id: 42 }] }), PHONE_NUMBER_ID),
    ).toEqual([]);
  });
});

describe('extractInboundStatuses', () => {
  function statusValue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '5511999999999', phone_number_id: PHONE_NUMBER_ID },
      statuses: [
        {
          id: 'wamid.status.sent.1',
          status: 'sent',
          timestamp: '1700000000',
          recipient_id: '5511987654321',
        },
      ],
      ...overrides,
    };
  }

  it('extrai os 4 statuses conhecidos com timestamp unix', () => {
    const value = statusValue({
      statuses: [
        { id: 'wamid.a', status: 'sent', timestamp: '1700000001' },
        { id: 'wamid.b', status: 'delivered', timestamp: '1700000002' },
        { id: 'wamid.c', status: 'read', timestamp: '1700000003' },
        { id: 'wamid.d', status: 'failed', timestamp: '1700000004' },
      ],
    });
    expect(extractInboundStatuses(metaPayload(value), PHONE_NUMBER_ID)).toEqual([
      { messageId: 'wamid.a', status: 'sent', timestamp: 1700000001 },
      { messageId: 'wamid.b', status: 'delivered', timestamp: 1700000002 },
      { messageId: 'wamid.c', status: 'read', timestamp: 1700000003 },
      { messageId: 'wamid.d', status: 'failed', timestamp: 1700000004 },
    ]);
  });

  it('timestamp ausente/inválido vira 0 (nunca lança)', () => {
    const value = statusValue({
      statuses: [
        { id: 'wamid.a', status: 'read' },
        { id: 'wamid.b', status: 'read', timestamp: 'não-numérico' },
      ],
    });
    const statuses = extractInboundStatuses(metaPayload(value), PHONE_NUMBER_ID);
    expect(statuses.map((s) => s.timestamp)).toEqual([0, 0]);
  });

  it('descarta statuses de outro phoneNumberId', () => {
    expect(extractInboundStatuses(metaPayload(statusValue()), 'outro-numero')).toEqual([]);
  });

  it('ignora statuses desconhecidos e entradas malformadas (nunca lança)', () => {
    const value = statusValue({
      statuses: [
        { id: 'wamid.a', status: 'read', timestamp: '1' },
        { id: 'wamid.b', status: 'unknown-status', timestamp: '2' },
        { id: 42, status: 'read', timestamp: '3' },
        { status: 'read', timestamp: '4' },
        'texto',
        null,
      ],
    });
    expect(extractInboundStatuses(metaPayload(value), PHONE_NUMBER_ID)).toEqual([
      { messageId: 'wamid.a', status: 'read', timestamp: 1 },
    ]);
  });

  it('payload malformado nunca lança — devolve []', () => {
    expect(extractInboundStatuses(null, PHONE_NUMBER_ID)).toEqual([]);
    expect(extractInboundStatuses({}, PHONE_NUMBER_ID)).toEqual([]);
    expect(extractInboundStatuses({ entry: 'não-array' }, PHONE_NUMBER_ID)).toEqual([]);
  });
});

describe('previewFromBody', () => {
  it('colapsa whitespace e trunca com reticências', () => {
    expect(previewFromBody('  olá\n\n  mundo   ', 20)).toBe('olá mundo');
    expect(previewFromBody('a'.repeat(200), 10)).toBe(`${'a'.repeat(9)}…`);
  });

  it('não trunca corpo menor que o máximo', () => {
    expect(previewFromBody('olá', 10)).toBe('olá');
  });
});

// ─── Extrator de pares WABA × phone_number_id (puro) ─────────────────
// entry[].id do webhook da Meta É o id real da conta WhatsApp Business —
// a auto-cura (healConnectionWabaIds) corrige conexões salvas com
// businessAccountId errado (causa de campanhas mortas em produção).
import { extractWabaPhonePairs } from './inbound-core';

describe('extractWabaPhonePairs', () => {
  it('extrai os pares de um payload real (mensagem + status)', () => {
    const payload = {
      entry: [
        {
          id: '103881264677337', // WABA id
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: {
                  display_phone_number: '5511963901921',
                  phone_number_id: '1301906819677251',
                },
                messages: [{ from: '5511999990000', id: 'wamid.XYZ', type: 'text' }],
              },
            },
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '1267048739835876' },
                statuses: [{ id: 'wamid.ABC', status: 'delivered' }],
              },
            },
          ],
        },
      ],
    };

    expect(extractWabaPhonePairs(payload)).toEqual([
      { wabaId: '103881264677337', phoneNumberId: '1301906819677251' },
      { wabaId: '103881264677337', phoneNumberId: '1267048739835876' },
    ]);
  });

  it('payload malformado → [] (nunca lança)', () => {
    expect(extractWabaPhonePairs(null)).toEqual([]);
    expect(extractWabaPhonePairs('nada')).toEqual([]);
    expect(extractWabaPhonePairs({ entry: 'não-array' })).toEqual([]);
    expect(extractWabaPhonePairs({ entry: [{ changes: [] }] })).toEqual([]);
  });

  it('ids fora do formato numérico da Meta são ignorados', () => {
    expect(
      extractWabaPhonePairs({
        entry: [
          {
            id: 'not-a-meta-id',
            changes: [{ value: { metadata: { phone_number_id: '1301906819677251' } } }],
          },
          {
            id: '103881264677337',
            changes: [{ value: { metadata: { phone_number_id: 'phone-num' } } }],
          },
        ],
      }),
    ).toEqual([]);
  });
});
