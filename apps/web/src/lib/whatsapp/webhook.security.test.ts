/**
 * Segurança do webhook do WhatsApp (Fase 4, projeto `security`):
 * propriedades de falha-fechada com banco REAL — payload NÃO assinado
 * nunca cria linha nem dispara resposta; replay do mesmo id de mensagem
 * não duplica nada (1 contato/conversa/mensagem/evento, 1 job); payload
 * malformado nunca derruba o handler (sem 500, sem linhas). Fetch é um
 * TRIPWIRE que lança: qualquer caminho que tente rede real falha alto.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/whatsapp/reply-queue', () => ({
  enqueueWhatsAppReply: vi.fn(),
}));

import { prisma } from '@smartatende/database';
import { POST } from '@/app/api/webhooks/whatsapp/[connectionId]/route';
import { encryptSecret, hashVerifyToken } from '@/lib/whatsapp/crypto';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';
import { enqueueWhatsAppReply } from '@/lib/whatsapp/reply-queue';

const runId = randomUUID().slice(0, 8);
const APP_SECRET = process.env.WHATSAPP_APP_SECRET ?? '';
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';
const PHONE_NUMBER_ID = `55${runId.slice(0, 6)}9999`;
const WA_ID = `55119993${runId.replace(/-/g, '').slice(0, 7)}`;

let tenantId = '';
let connectionId = '';

function makePayload(id: string) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'entry-1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: PHONE_NUMBER_ID },
              contacts: [{ profile: { name: 'Maria Cliente' }, wa_id: WA_ID }],
              messages: [
                {
                  from: WA_ID,
                  id,
                  timestamp: '1700000000',
                  type: 'text',
                  text: { body: 'Olá, tudo bem?' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

function sign(body: string) {
  const digest = createHmac('sha256', APP_SECRET).update(body, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

function postRequest(url: string, body: string, signature?: string) {
  return new Request(url, {
    method: 'POST',
    headers: signature ? { 'x-hub-signature-256': signature } : {},
    body,
  });
}

async function counts() {
  // Eventos escopados pelo prefixo deste run: WebhookEvent não tem
  // tenantId (cascade não alcança) e a contagem global enxergaria eventos
  // de outras execuções/suítes — o teste é sobre O QUE ESTE RUN cria.
  const [contacts, conversations, messages, events] = await Promise.all([
    prisma.contact.count({ where: { tenantId } }),
    prisma.conversation.count({ where: { tenantId } }),
    prisma.message.count({ where: { conversation: { tenantId } } }),
    prisma.webhookEvent.count({
      where: { source: 'WHATSAPP', externalId: { startsWith: `wamid_sec_${runId}` } },
    }),
  ]);
  return { contacts, conversations, messages, events };
}

beforeAll(async () => {
  if (!APP_SECRET || !AUTH_SECRET) {
    throw new Error(
      'WHATSAPP_APP_SECRET/AUTH_SECRET ausentes no .env — necessárias para o webhook do WhatsApp.',
    );
  }
  // Tripwire: nenhum caminho destes testes pode chamar rede real.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('fetch real chamado no teste de segurança'))),
  );
  vi.mocked(enqueueWhatsAppReply).mockResolvedValue(true);

  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `wa-sec-${runId}`, name: 'WA Security Tenant', planId: starter.id },
  });
  tenantId = tenant.id;

  await prisma.subscription.create({
    data: { tenantId, planId: starter.id, status: 'ACTIVE' },
  });

  const waConnection = await prisma.whatsAppConnection.create({
    data: {
      tenantId,
      phoneNumberId: PHONE_NUMBER_ID,
      businessAccountId: `12${runId.slice(0, 6)}9999`,
      accessTokenEncrypted: encryptSecret(`EAAG-${runId}`, AUTH_SECRET),
      verifyTokenHash: hashVerifyToken(`verify-${runId}`),
      status: 'ACTIVE',
      webhookVerifiedAt: new Date(),
    },
  });
  connectionId = waConnection.id;
});

afterAll(async () => {
  closeRealtimePublisher();
  // Eventos próprios na mão: sem tenantId, o cascade do tenant não alcança
  // o WebhookEvent — sem esta linha cada run deixaria lixo no banco.
  await prisma.webhookEvent.deleteMany({
    where: { externalId: { startsWith: `wamid_sec_${runId}` } },
  });
  await prisma.tenant.deleteMany({ where: { id: tenantId } }); // cascade
  await prisma.$disconnect();
});

const BASE = 'http://localhost/api/webhooks/whatsapp';

describe('webhook do WhatsApp (segurança)', () => {
  it('payload sem assinatura → 401: zero linhas, zero resposta, zero rede', async () => {
    const body = makePayload(`wamid_sec_${runId}_nosig`);
    const response = await POST(postRequest(`${BASE}/${connectionId}`, body), {
      params: Promise.resolve({ connectionId }),
    });
    expect(response.status).toBe(401);
    expect(await counts()).toEqual({ contacts: 0, conversations: 0, messages: 0, events: 0 });
    expect(enqueueWhatsAppReply).not.toHaveBeenCalled();
  });

  it('id de mensagem duplicado (replay) → 1 contato/conversa/mensagem/evento, 1 job', async () => {
    const id = `wamid_sec_${runId}_dup`;
    const body = makePayload(id);

    const first = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true, messages: 1, statuses: 0 });

    // Replay da Meta (mesmo corpo assinado): nada duplica, job não repete.
    const replay = await POST(postRequest(`${BASE}/${connectionId}`, body, sign(body)), {
      params: Promise.resolve({ connectionId }),
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, messages: 0, statuses: 0 });

    expect(await counts()).toEqual({ contacts: 1, conversations: 1, messages: 1, events: 1 });
    expect(enqueueWhatsAppReply).toHaveBeenCalledTimes(1);
  });

  it('payloads malformados (assinados) → sem linhas e nunca 500', async () => {
    const cases: Array<{ label: string; body: string; expectedStatus: number }> = [
      { label: 'JSON array', body: JSON.stringify([{ entry: [] }]), expectedStatus: 200 },
      {
        label: 'entry inválido',
        body: JSON.stringify({ entry: 'não-array' }),
        expectedStatus: 200,
      },
      {
        label: 'mensagem sem id string',
        body: JSON.stringify({
          entry: [
            {
              changes: [
                {
                  value: {
                    metadata: { phone_number_id: PHONE_NUMBER_ID },
                    messages: [{ id: 42, from: WA_ID, type: 'text', text: { body: 'x' } }],
                  },
                },
              ],
            },
          ],
        }),
        expectedStatus: 200,
      },
      { label: 'corpo não-JSON', body: 'não é json', expectedStatus: 400 },
    ];

    for (const testCase of cases) {
      const response = await POST(
        postRequest(`${BASE}/${connectionId}`, testCase.body, sign(testCase.body)),
        { params: Promise.resolve({ connectionId }) },
      );
      expect(response.status, testCase.label).toBe(testCase.expectedStatus);
    }

    expect(await counts()).toEqual({ contacts: 1, conversations: 1, messages: 1, events: 1 });
    expect(enqueueWhatsAppReply).toHaveBeenCalledTimes(1);
  });
});
