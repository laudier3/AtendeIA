/**
 * Unit dos parsers da Evolution (webhook Baileys): `unknown` entra, tipo
 * interno sai — parsing 100% defensivo. Contrato de segurança do canal
 * alternativo: SÓ conversa direta (1:1) é tratada (grupos/listas/status/
 * fromMe descartados), mídia não é texto, timestamps normalizados
 * (segundos → ms) sem inventar data, estados mapeados para o enum interno
 * e QR/status de entrega só quando bem-formados. Nenhum parser lança.
 */
import { describe, expect, it } from 'vitest';

import {
  normalizeQrBase64,
  parseEvolutionConnectionState,
  parseEvolutionMessage,
  parseEvolutionMessageUpdate,
  parseEvolutionQr,
} from '@/lib/evolution/evolution-message';

const WA_ID = '5511999990000';

function upsertPayload(overrides: Record<string, unknown>): unknown {
  return {
    event: 'MESSAGES_UPSERT',
    instance: 'st-x',
    message: {
      key: { remoteJid: `${WA_ID}@s.whatsapp.net`, fromMe: false, id: 'MSG1' },
      message: { conversation: 'Olá, quero um orçamento' },
      pushName: 'Maria Cliente',
      messageTimestamp: 1700000000,
      ...overrides,
    },
  };
}

describe('parseEvolutionMessage (MESSAGES_UPSERT)', () => {
  it('mensagem direta de texto vira o formato interno (timestamp em segundos → ms)', () => {
    const parsed = parseEvolutionMessage(upsertPayload({}));

    expect(parsed).toEqual({
      messageId: 'MSG1',
      from: WA_ID,
      senderName: 'Maria Cliente',
      text: 'Olá, quero um orçamento',
      timestamp: 1700000000 * 1000,
    });
  });

  it('extendedTextMessage (formatação/links) também é texto', () => {
    const parsed = parseEvolutionMessage(
      upsertPayload({ message: { extendedTextMessage: { text: 'Visite o site' } } }),
    );

    expect(parsed?.text).toBe('Visite o site');
  });

  it('timestamp em MILISSEGUNDOS (forks) não é multiplicado; ausente vira 0', () => {
    expect(
      parseEvolutionMessage(upsertPayload({ messageTimestamp: 1700000000000 }))?.timestamp,
    ).toBe(1700000000000);
    expect(parseEvolutionMessage(upsertPayload({ messageTimestamp: undefined }))?.timestamp).toBe(
      0,
    );
  });

  it('sem pushName vira string vazia (nunca inventamos nome)', () => {
    expect(parseEvolutionMessage(upsertPayload({ pushName: undefined }))?.senderName).toBe('');
  });

  it('fromMe (eco do que NÓS enviamos) é descartado — no topo E dentro de key', () => {
    // Flag no TOPO do objeto message (versões que não o repetem em key).
    expect(parseEvolutionMessage(upsertPayload({ fromMe: true }))).toBeNull();

    // Flag dentro de key (formato canônico do Baileys) — com o topo ausente.
    const payload = upsertPayload({ fromMe: undefined });
    (payload as { message: { key: Record<string, unknown> } }).message.key['fromMe'] = true;
    expect(parseEvolutionMessage(payload)).toBeNull();
  });

  it('grupo (@g.us), lista (@broadcast) e status oficial são descartados', () => {
    for (const remoteJid of [
      '120363000000000000@g.us',
      '5511999990000@broadcast',
      'status@broadcast',
      '120363000000000000@newsletter',
    ]) {
      const payload = upsertPayload({});
      (payload as { message: { key: Record<string, unknown> } }).message.key['remoteJid'] =
        remoteJid;
      expect(parseEvolutionMessage(payload), remoteJid).toBeNull();
    }
  });

  it('mídia (imagem/áudio), reação e edição (update) não são texto → null', () => {
    for (const message of [
      { imageMessage: { url: 'https://x' } },
      { audioMessage: {} },
      { reactionMessage: { text: '👍' } },
      { update: { message: { conversation: 'editado' } } },
    ]) {
      expect(parseEvolutionMessage(upsertPayload({ message }))).toBeNull();
    }
  });

  it('2.3.7 (messages.upsert): mensagem sob `data` (ou `data.message`) é aceita', () => {
    // Contrato real da v2.3.7: o evento aninha a mensagem sob `data`
    // (às vezes `data` É a mensagem, às vezes ela vem em `data.message`).
    const message = {
      key: { remoteJid: `${WA_ID}@s.whatsapp.net`, fromMe: false, id: 'MSG2' },
      message: { conversation: 'Olá da 2.3.7' },
      pushName: 'Cliente Novo',
      messageTimestamp: 1700000001,
    };
    expect(
      parseEvolutionMessage({ event: 'messages.upsert', instance: 'st-x', data: message }),
    ).toEqual({
      messageId: 'MSG2',
      from: WA_ID,
      senderName: 'Cliente Novo',
      text: 'Olá da 2.3.7',
      timestamp: 1700000001 * 1000,
    });
    expect(
      parseEvolutionMessage({ event: 'messages.upsert', instance: 'st-x', data: { message } }),
    ).toEqual({
      messageId: 'MSG2',
      from: WA_ID,
      senderName: 'Cliente Novo',
      text: 'Olá da 2.3.7',
      timestamp: 1700000001 * 1000,
    });
  });

  it('malformado (sem key, sem id, payload não-objeto) → null sem lançar', () => {
    expect(parseEvolutionMessage(null)).toBeNull();
    expect(parseEvolutionMessage('texto')).toBeNull();
    expect(parseEvolutionMessage({ event: 'MESSAGES_UPSERT' })).toBeNull();
    expect(
      parseEvolutionMessage(
        upsertPayload({ key: { remoteJid: `${WA_ID}@s.whatsapp.net`, fromMe: false } }),
      ),
    ).toBeNull();
    expect(
      parseEvolutionMessage(
        upsertPayload({ key: { remoteJid: 'sem-arroba', fromMe: false, id: 'X' } }),
      ),
    ).toBeNull();
  });
});

describe('parseEvolutionConnectionState (CONNECTION_UPDATE)', () => {
  it('open → CONNECTED com o número (data.remoteJid)', () => {
    expect(
      parseEvolutionConnectionState({
        event: 'CONNECTION_UPDATE',
        state: 'open',
        data: { remoteJid: `${WA_ID}@s.whatsapp.net` },
      }),
    ).toEqual({ state: 'CONNECTED', remoteJid: WA_ID });
  });

  it('open → CONNECTED com o número vindo de instanceData (versões diferentes)', () => {
    expect(
      parseEvolutionConnectionState({
        event: 'CONNECTION_UPDATE',
        state: 'open',
        instanceData: { remoteJid: `${WA_ID}@s.whatsapp.net` },
      }),
    ).toEqual({ state: 'CONNECTED', remoteJid: WA_ID });
  });

  it('open sem remoteJid (ou JID de grupo) → CONNECTED sem número inventado', () => {
    expect(parseEvolutionConnectionState({ event: 'CONNECTION_UPDATE', state: 'open' })).toEqual({
      state: 'CONNECTED',
      remoteJid: null,
    });
    expect(
      parseEvolutionConnectionState({
        event: 'CONNECTION_UPDATE',
        state: 'open',
        data: { remoteJid: '120363000000000000@g.us' },
      }),
    ).toEqual({ state: 'CONNECTED', remoteJid: null });
  });

  it('connecting/pairing/refactoring → CONNECTING; close e afins → DISCONNECTED', () => {
    for (const state of ['connecting', 'pairing', 'refactoring']) {
      expect(parseEvolutionConnectionState({ state })).toEqual({
        state: 'CONNECTING',
        remoteJid: null,
      });
    }
    for (const state of ['close', 'browserClose', 'conflict']) {
      expect(parseEvolutionConnectionState({ state })).toEqual({
        state: 'DISCONNECTED',
        remoteJid: null,
      });
    }
  });

  it('2.3.7 (connection.update): estado aninhado em `data.state`', () => {
    // Contrato real da v2.3.7: o evento é `connection.update` e o estado
    // vem DENTRO de `data` (com o remoteJid junto).
    expect(
      parseEvolutionConnectionState({
        event: 'connection.update',
        instance: 'st-x',
        data: {
          instance: 'st-x',
          state: 'open',
          statusReason: 200,
          remoteJid: `${WA_ID}@s.whatsapp.net`,
        },
      }),
    ).toEqual({ state: 'CONNECTED', remoteJid: WA_ID });
    expect(
      parseEvolutionConnectionState({
        event: 'connection.update',
        data: { state: 'connecting' },
      }),
    ).toEqual({ state: 'CONNECTING', remoteJid: null });
  });

  it('caixa alta é aceita (normalização) e malformado → null', () => {
    expect(parseEvolutionConnectionState({ state: 'OPEN' })?.state).toBe('CONNECTED');
    expect(parseEvolutionConnectionState({})).toBeNull();
    expect(parseEvolutionConnectionState({ state: 42 })).toBeNull();
    expect(parseEvolutionConnectionState(null)).toBeNull();
  });
});

describe('parseEvolutionQr (QRCODE_UPDATED)', () => {
  it('QR bem-formado vira base64 + count', () => {
    expect(
      parseEvolutionQr({ event: 'QRCODE_UPDATED', qrcode: { base64: 'iVBORw0KGgo', count: 7 } }),
    ).toEqual({ base64: 'iVBORw0KGgo', count: 7 });
  });

  it('2.3.7 (qrcode.updated): data.qrcode, base64 COM prefixo data URI, sem count', () => {
    // Contrato real da v2.3.7: aninhado em `data.qrcode`, a imagem vem JÁ
    // com o prefixo data URI (o client montaria prefixo duplicado → branco)
    // e o webhook NÃO manda `count` (dedup fica por conta do service layer).
    expect(
      parseEvolutionQr({
        event: 'qrcode.updated',
        instance: 'st-x',
        data: {
          qrcode: { instance: 'st-x', base64: 'data:image/png;base64,iVBORw0KGgo', code: 'x' },
        },
      }),
    ).toEqual({ base64: 'iVBORw0KGgo', count: null });
  });

  it('resposta do /instance/connect (base64+count no TOPO, sem wrapper) é aceita', () => {
    expect(parseEvolutionQr({ base64: 'iVBORw0KGgoAAA', count: 2 })).toEqual({
      base64: 'iVBORw0KGgoAAA',
      count: 2,
    });
    // { count: 0 } sem imagem = QR ainda não nasceu → null suave.
    expect(parseEvolutionQr({ count: 0 })).toBeNull();
  });

  it('normalizeQrBase64 tira o prefixo data URI; base64 cru fica intacto', () => {
    expect(normalizeQrBase64('data:image/png;base64,iVBORw0KGgo')).toBe('iVBORw0KGgo');
    expect(normalizeQrBase64('data:image/jpeg;base64,AAAA')).toBe('AAAA');
    expect(normalizeQrBase64('iVBORw0KGgo')).toBe('iVBORw0KGgo');
  });

  it('malformado (sem imagem, count não-numérico) → null', () => {
    expect(parseEvolutionQr({ qrcode: { count: 7 } })).toBeNull();
    expect(parseEvolutionQr({ qrcode: { base64: 'x', count: 'sete' } })).toBeNull();
    expect(parseEvolutionQr({})).toBeNull();
    expect(parseEvolutionQr('texto')).toBeNull();
  });
});

describe('parseEvolutionMessageUpdate (MESSAGES_UPDATE)', () => {
  function updatePayload(messageStatus: string, messageId = 'OUT1', timestamp = 1700000100) {
    return {
      event: 'MESSAGES_UPDATE',
      instance: 'st-x',
      data: { key: { id: messageId }, messageStatus, messageTimestamp: timestamp },
    };
  }

  it('mapeia os status do Baileys para o enum interno', () => {
    expect(parseEvolutionMessageUpdate(updatePayload('server_ack'))?.status).toBe('SENT');
    expect(parseEvolutionMessageUpdate(updatePayload('delivery_ack'))?.status).toBe('DELIVERED');
    expect(parseEvolutionMessageUpdate(updatePayload('read'))?.status).toBe('READ');
    expect(parseEvolutionMessageUpdate(updatePayload('played'))?.status).toBe('READ');
    expect(parseEvolutionMessageUpdate(updatePayload('error'))?.status).toBe('FAILED');
  });

  it('caixa alta normaliza; timestamp em segundos → ms', () => {
    expect(parseEvolutionMessageUpdate(updatePayload('DELIVERY_ACK'))?.status).toBe('DELIVERED');
    expect(parseEvolutionMessageUpdate(updatePayload('delivery_ack'))?.timestamp).toBe(
      1700000100 * 1000,
    );
  });

  it('status sem efeito (pending/canceled) e malformado → null', () => {
    expect(parseEvolutionMessageUpdate(updatePayload('pending'))).toBeNull();
    expect(parseEvolutionMessageUpdate(updatePayload('canceled'))).toBeNull();
    expect(parseEvolutionMessageUpdate({ event: 'MESSAGES_UPDATE' })).toBeNull();
    expect(parseEvolutionMessageUpdate(updatePayload('delivery_ack', ''))).toBeNull();
    expect(parseEvolutionMessageUpdate(null)).toBeNull();
  });
});
