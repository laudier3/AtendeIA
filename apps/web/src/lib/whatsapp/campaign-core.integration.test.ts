/**
 * Integração do core de envio de campanhas (Fase 9): Postgres e Redis
 * REAIS, Graph SEMPRE mockado (nunca graph.facebook.com) e `now`
 * injetado — a janela de 24h é provada com mensagens INBOUND sintéticas
 * em now-2h (passa) e now-25h (FORA_DA_JANELA_24H). Cobre: happy path
 * (imagem), texto sem imagem, template ignorando janela (com pré-validação
 * na Meta), opt-out, consentimento (SEM_CONSENTIMENTO), telefone inválido
 * (TELEFONE_INVALIDO), 131050 (opt-out nativo → OPTED_OUT), 131047 por
 * destinatário, gate TEMPLATE_INVALIDO (pendente/idioma errado),
 * checkpoint (erro sistêmico → retry retoma só PENDING), claim/skip,
 * fallback #131030 entre conexões e failCampaignExhausted.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 * Este arquivo NÃO usa filas — o processamento é chamado direto com
 * deps injetados (o processador/worker tem cobertura própria de
 * integração no fluxo de respostas).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '@smartatende/database';

import {
  failCampaignExhausted,
  loadWindowMap,
  processWhatsAppCampaign,
} from '@/lib/whatsapp/campaign-core';
import { isWhatsAppOptedOut, registerWhatsAppOptOut } from '@/lib/whatsapp/marketing-opt-out';
import { closeRealtimePublisher } from '@/lib/whatsapp/realtime';
import { encryptSecret } from '@/lib/whatsapp/crypto';

const runId = randomUUID().slice(0, 8);
const AUTH_SECRET = process.env.AUTH_SECRET ?? '';

const tenantIds: string[] = [];
let starterPlanId = '';
let scenarioCounter = 0;

/** Agora do cenário — todas as datas (scheduledAt, inbound) partem dele. */
const NOW = new Date('2026-09-30T15:00:00Z'); // 12:00 BRT

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Stub de fetch: UMA rota decide por URL (phoneNumberId) — nenhuma
 * chamada escapa para APIs reais. Devolve o mock para asserts de calls. */
function stubGraph(route: (url: string, body: Record<string, unknown>) => Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    return route(url, body);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/**
 * Cenário completo: tenant + assinatura + N conexões ACTIVE + campanha
 * SCHEDULED com recipients (contatos + opcional inbound para a janela).
 */
async function seedScenario(opts: {
  templateName?: string | null;
  templateLanguage?: string | null;
  offerImageUrl?: string | null;
  subscriptionStatus?: 'ACTIVE' | 'CANCELED';
  connectionCount?: number;
  recipients: Array<{
    phone: string;
    inboundHoursAgo?: number;
    noContact?: boolean;
    noConsent?: boolean;
  }>;
  scheduledAt?: Date;
}) {
  scenarioCounter += 1;
  const tenant = await prisma.tenant.create({
    data: {
      slug: `wa-camp-${scenarioCounter}-${runId}`,
      name: 'WA Campaign Tenant',
      planId: starterPlanId,
    },
  });
  tenantIds.push(tenant.id);

  await prisma.subscription.create({
    data: {
      tenantId: tenant.id,
      planId: starterPlanId,
      status: opts.subscriptionStatus ?? 'ACTIVE',
    },
  });

  const connections = [];
  for (let index = 0; index < (opts.connectionCount ?? 1); index++) {
    connections.push(
      await prisma.whatsAppConnection.create({
        data: {
          tenantId: tenant.id,
          phoneNumberId: `wpn-${runId}-${scenarioCounter}-${index}`,
          businessAccountId: `12${runId.slice(0, 6)}${scenarioCounter}${index}`,
          accessTokenEncrypted: encryptSecret(`EAAG-${runId}`, AUTH_SECRET),
          verifyTokenHash: `verify-${runId}`,
          status: 'ACTIVE',
          // Determinístico: a ordem createdAt decide a ordem do fallback
          // (o core itera por createdAt asc) — sem isso o empate de
          // milissegundos entre linhas criadas juntas quebraria o teste.
          createdAt: new Date(NOW.getTime() - ((opts.connectionCount ?? 1) - index) * 1000),
        },
      }),
    );
  }

  const campaign = await prisma.campaign.create({
    data: {
      tenantId: tenant.id,
      channel: 'WHATSAPP',
      status: 'SCHEDULED',
      scheduledAt: opts.scheduledAt ?? NOW,
      content: 'Aproveite, só hoje!',
      templateName: opts.templateName ?? null,
      templateLanguage: opts.templateLanguage ?? null,
      offerTitle: 'Camiseta Algodão Premium',
      offerPriceLabel: 'R$ 79,90',
      offerUrl: 'https://loja.example.com/p/1',
      offerImageUrl: opts.offerImageUrl ?? null,
    },
  });

  const recipients = [];
  for (const [index, spec] of opts.recipients.entries()) {
    let contactId: string | null = null;
    if (!spec.noContact) {
      const contact = await prisma.contact.create({
        data: { tenantId: tenant.id, name: `Cliente ${index}`, phone: spec.phone, type: 'LEAD' },
      });
      contactId = contact.id;
      if (spec.inboundHoursAgo !== undefined) {
        const conversation = await prisma.conversation.create({
          data: { tenantId: tenant.id, contactId: contact.id, status: 'UNREAD' },
        });
        await prisma.message.create({
          data: {
            conversationId: conversation.id,
            direction: 'INBOUND',
            body: 'Olá!',
            createdAt: new Date(NOW.getTime() - spec.inboundHoursAgo * 60 * 60 * 1000),
          },
        });
      }
    }
    recipients.push(
      await prisma.campaignRecipient.create({
        data: {
          campaignId: campaign.id,
          contactId,
          phone: spec.phone,
          consentedAt: spec.noConsent ? null : NOW,
        },
      }),
    );
  }

  return { tenant, campaign, connections, recipients };
}

async function recipientStatus(
  campaignId: string,
): Promise<Array<{ phone: string | null; status: string; error: string | null }>> {
  const rows = await prisma.campaignRecipient.findMany({
    where: { campaignId },
    orderBy: { createdAt: 'asc' },
    select: { phone: true, status: true, error: true },
  });
  return rows.map((row) => ({ phone: row.phone, status: row.status, error: row.error }));
}

beforeAll(async () => {
  if (!AUTH_SECRET) {
    throw new Error('AUTH_SECRET ausente no .env — necessária para encriptar o token da conexão.');
  }
  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  starterPlanId = starter.id;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  closeRealtimePublisher();
  await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
});

describe('processWhatsAppCampaign (Postgres/Redis reais, Graph mockado)', () => {
  it('happy path: imagem com legenda, ambos dentro da janela → SENT + feed', async () => {
    const { campaign, connections } = await seedScenario({
      offerImageUrl: 'https://loja.example.com/img/1.jpg',
      recipients: [
        { phone: '5511900000001', inboundHoursAgo: 2 },
        { phone: '5511900000002', inboundHoursAgo: 1 },
      ],
    });

    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = stubGraph((url, body) => {
      bodies.push(body);
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_camp_${runId}_${bodies.length}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 2, failed: 0 });

    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(stored.status).toBe('SENT');

    // 2 envios type image com legenda com título/preço/link + texto custom.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const body of bodies) {
      expect(body.type).toBe('image');
      const image = body.image as { link: string; caption: string };
      expect(image.link).toBe('https://loja.example.com/img/1.jpg');
      expect(image.caption).toContain('🔥 Oferta do dia: Camiseta Algodão Premium');
      expect(image.caption).toContain('R$ 79,90');
      expect(image.caption).toContain('https://loja.example.com/p/1');
      expect(image.caption).toContain('Aproveite, só hoje!');
    }

    // Feed do painel: OUTBOUND persistido com externalId em cada conversa.
    const statuses = await recipientStatus(campaign.id);
    expect(statuses.every((row) => row.status === 'SENT')).toBe(true);
    const outbound = await prisma.message.count({
      where: { direction: 'OUTBOUND', conversation: { tenantId: campaign.tenantId } },
    });
    expect(outbound).toBe(2);
  });

  it('sem imagem → texto (título + link) para preview da Meta', async () => {
    const { campaign, connections } = await seedScenario({
      offerImageUrl: null,
      recipients: [{ phone: '5511900000003', inboundHoursAgo: 1 }],
    });

    const bodies: Array<Record<string, unknown>> = [];
    stubGraph((url, body) => {
      bodies.push(body);
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_txt_${runId}_${bodies.length}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result.status).toBe('SENT');
    expect(bodies[0]!.type).toBe('text');
    const text = (bodies[0]!.text as { body: string }).body;
    expect(text).toContain('Camiseta Algodão Premium');
    expect(text).toContain('https://loja.example.com/p/1');
  });

  it('janela de 24h: inbound de 2h passa; de 25h → FORA_DA_JANELA_24H', async () => {
    const { campaign, recipients, connections } = await seedScenario({
      offerImageUrl: null,
      recipients: [
        { phone: '5511900000004', inboundHoursAgo: 2 },
        { phone: '5511900000005', inboundHoursAgo: 25 },
      ],
    });

    let calls = 0;
    stubGraph((url) => {
      calls += 1;
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_win_${runId}_${calls}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1, failed: 1 });
    expect(calls).toBe(1); // o fora da janela NUNCA chega ao Graph

    const statuses = await recipientStatus(campaign.id);
    expect(statuses[0]!.status).toBe('SENT');
    expect(statuses[1]).toMatchObject({ status: 'FAILED', error: 'FORA_DA_JANELA_24H' });
    expect(recipients[1]!.contactId).not.toBeNull();
  });

  it('template aprovado ignora a janela: envia para quem nunca escreveu', async () => {
    const { campaign, connections } = await seedScenario({
      templateName: 'oferta_teste',
      templateLanguage: 'pt_BR',
      recipients: [{ phone: '5511900000006' }, { phone: '5511900000007' }],
    });

    const bodies: Array<Record<string, unknown>> = [];
    stubGraph((url, body) => {
      bodies.push(body);
      // Pré-validação do template (GET /message_templates): APPROVED +
      // MARKETING + pt_BR + 1 parâmetro {{1}} no body.
      if (url.includes('message_templates')) {
        return jsonResponse({
          data: [
            {
              name: 'oferta_teste',
              status: 'APPROVED',
              category: 'MARKETING',
              language: 'pt_BR',
              components: [
                {
                  type: 'BODY',
                  text: '🔥 Oferta do dia: {{1}}',
                  parameters: [{ type: 'text', text: '{{1}}' }],
                },
              ],
            },
          ],
        });
      }
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_tpl_${runId}_${bodies.length}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 2, failed: 0 });
    // 1 GET de templates + 2 POSTs de envio.
    expect(bodies.filter((body) => body.type === 'template')).toHaveLength(2);
    for (const body of bodies) {
      if (body.type !== 'template') continue;
      expect(body.template).toMatchObject({ name: 'oferta_teste', language: { code: 'pt_BR' } });
      expect(
        (body.template as { components: Array<{ parameters: Array<{ text: string }> }> })
          .components[0]!.parameters[0]!.text,
      ).toContain('Camiseta Algodão Premium');
    }
  });

  it('opt-out: destinatário registrado não recebe (OPTED_OUT) e não chama o Graph', async () => {
    const { tenant, campaign, connections } = await seedScenario({
      recipients: [
        { phone: '5511900000008', inboundHoursAgo: 1 },
        { phone: '5511900000009', inboundHoursAgo: 1 },
      ],
    });
    await registerWhatsAppOptOut(tenant.id, '5511900000009');

    let calls = 0;
    stubGraph((url) => {
      calls += 1;
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_opt_${runId}_${calls}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1, failed: 0 });
    expect(calls).toBe(1); // o contato em opt-out NUNCA chega ao Graph

    const statuses = await recipientStatus(campaign.id);
    expect(statuses[0]!.status).toBe('SENT');
    expect(statuses[1]!.status).toBe('OPTED_OUT');
  });

  it('checkpoint: erro sistêmico relança e o retry retoma SÓ os PENDING', async () => {
    const { campaign, connections } = await seedScenario({
      recipients: [
        { phone: '5511900000010', inboundHoursAgo: 1 },
        { phone: '5511900000011', inboundHoursAgo: 1 },
      ],
    });

    // 1º processamento: 1º destinatário OK; 2º recebe 500 → throw (retry).
    let calls = 0;
    stubGraph((url) => {
      calls += 1;
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      if (calls === 2) return jsonResponse({ error: { message: 'indisponível' } }, 500);
      return jsonResponse({ messages: [{ id: `wamid_ck_${runId}_${calls}` }] });
    });
    await expect(processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 })).rejects.toThrow(
      'Erro do servidor da Meta.',
    );
    expect((await recipientStatus(campaign.id)).map((row) => row.status)).toEqual([
      'SENT',
      'PENDING',
    ]);

    // 2º processamento: só o PENDING vai ao Graph (chamadas 3+ são dele).
    stubGraph((url) => {
      calls += 1;
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_ck_${runId}_${calls}` }] });
    });
    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1, failed: 0 });
    expect(calls).toBe(3); // 1 ok + 1 falha + 1 retry — nunca reenvia o SENT
    expect((await recipientStatus(campaign.id)).map((row) => row.status)).toEqual(['SENT', 'SENT']);
  });

  it('claim: campanha concluída/cancelada → SKIPPED sem envio', async () => {
    const { campaign } = await seedScenario({
      recipients: [{ phone: '5511900000012', inboundHoursAgo: 1 }],
    });
    await prisma.campaign.update({ where: { id: campaign.id }, data: { status: 'CANCELLED' } });

    stubGraph(() => jsonResponse({ messages: [{ id: `wamid_skip_${runId}` }] }));
    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SKIPPED', reason: 'current:CANCELLED' });

    const after = await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: 'SENT' },
    });
    await expect(
      processWhatsAppCampaign(after.id, { now: NOW, pacingMs: 0 }),
    ).resolves.toMatchObject({ status: 'SKIPPED', reason: 'current:SENT' });
  });

  it('agendamento futuro (job cedo) → SKIPPED sem claim', async () => {
    const { campaign } = await seedScenario({
      recipients: [{ phone: '5511900000013', inboundHoursAgo: 1 }],
      scheduledAt: new Date(NOW.getTime() + 60 * 60 * 1000),
    });

    stubGraph(() => jsonResponse({ messages: [{ id: `wamid_early_${runId}` }] }));
    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result.status).toBe('SKIPPED');

    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(stored.status).toBe('SCHEDULED');
  });

  it('#131030 numa conexão → fallback para a próxima; todas → SEM_CONEXAO_DISPONIVEL', async () => {
    const { campaign, connections } = await seedScenario({
      connectionCount: 2,
      recipients: [{ phone: '5511900000014', inboundHoursAgo: 1 }],
    });

    const calls: string[] = [];
    stubGraph((url) => {
      calls.push(url);
      if (url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: '(#131030) número fora da lista' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_fb_${runId}` }] });
    });
    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1 });
    expect(calls).toHaveLength(2); // 1ª falha 131030, 2ª conexão envia

    // A conversa criada fica vinculada à conexão que REALMENTE enviou.
    const conversation = await prisma.conversation.findFirstOrThrow({
      where: { tenantId: campaign.tenantId },
      select: { connectionId: true },
    });
    expect(conversation.connectionId).toBe(connections[1]!.id);
  });

  it('todas as conexões #131030 → FAILED SEM_CONEXAO_DISPONIVEL e continua a campanha', async () => {
    const { campaign, connections } = await seedScenario({
      connectionCount: 2,
      recipients: [{ phone: '5511900000015', inboundHoursAgo: 1 }],
    });

    stubGraph((url) => {
      if (
        url.includes(connections[0]!.phoneNumberId) ||
        url.includes(connections[1]!.phoneNumberId)
      ) {
        return jsonResponse({ error: { message: '(#131030) número fora da lista' } }, 400);
      }
      return jsonResponse({ error: { message: 'número inesperado' } }, 400);
    });
    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 0, failed: 1 });

    const statuses = await recipientStatus(campaign.id);
    expect(statuses[0]).toMatchObject({ status: 'FAILED', error: 'SEM_CONEXAO_DISPONIVEL' });
  });

  it('sem consentimento (consentedAt null) → FAILED SEM_CONSENTIMENTO (nunca chega ao Graph)', async () => {
    const { campaign, connections } = await seedScenario({
      recipients: [
        { phone: '5511900000022', inboundHoursAgo: 1, noConsent: true },
        { phone: '5511900000023', inboundHoursAgo: 1 },
      ],
    });

    let calls = 0;
    stubGraph((url) => {
      calls += 1;
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_cons_${runId}_${calls}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1, failed: 1 });
    expect(calls).toBe(1); // só o contato consentido chega ao Graph

    const statuses = await recipientStatus(campaign.id);
    expect(statuses[0]).toMatchObject({ status: 'FAILED', error: 'SEM_CONSENTIMENTO' });
    expect(statuses[1]!.status).toBe('SENT');
  });

  it('telefone sem DDI ou não numérico → FAILED TELEFONE_INVALIDO (nunca chega ao Graph)', async () => {
    const { campaign, connections } = await seedScenario({
      recipients: [
        { phone: '1234567', inboundHoursAgo: 1 }, // curto demais p/ wa_id
        { phone: '5511abcd', inboundHoursAgo: 1 }, // letras viram '' após normalizar
      ],
    });

    let calls = 0;
    stubGraph((url) => {
      calls += 1;
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_ph_${runId}_${calls}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 0, failed: 2 });
    expect(calls).toBe(0); // nenhum telefone inválido chega ao Graph

    const statuses = await recipientStatus(campaign.id);
    expect(statuses.every((row) => row.error === 'TELEFONE_INVALIDO')).toBe(true);
    expect(statuses.every((row) => row.status === 'FAILED')).toBe(true);
  });

  it('131050 (opt-out nativo da Meta) → registra opt-out local e marca OPTED_OUT', async () => {
    const { tenant, campaign, connections } = await seedScenario({
      recipients: [{ phone: '5511900000026', inboundHoursAgo: 1 }],
    });

    let calls = 0;
    stubGraph((url) => {
      calls += 1;
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      // Contato pediu descadastro DIRETO no WhatsApp (opt-out nativo).
      return jsonResponse({ error: { code: 131050, message: 'Recipient opted out' } }, 400);
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 0, failed: 0 });
    expect(calls).toBe(1);

    const statuses = await recipientStatus(campaign.id);
    expect(statuses[0]!.status).toBe('OPTED_OUT');
    // O opt-out local nasce do 131050 — campanhas futuras nunca reenviam.
    expect(await isWhatsAppOptedOut(tenant.id, '5511900000026')).toBe(true);
  });

  it('131047 por destinatário → FAILED FORA_DA_JANELA_24H e a campanha continua', async () => {
    const { campaign, connections } = await seedScenario({
      recipients: [
        { phone: '5511900000027', inboundHoursAgo: 1 },
        { phone: '5511900000028', inboundHoursAgo: 1 },
      ],
    });

    let posts = 0;
    stubGraph((url) => {
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      posts += 1;
      if (posts === 1) {
        return jsonResponse({ error: { code: 131047, message: 'Window expired' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_win_${runId}_${posts}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1, failed: 1 });

    const statuses = await recipientStatus(campaign.id);
    expect(statuses[0]).toMatchObject({ status: 'FAILED', error: 'FORA_DA_JANELA_24H' });
    expect(statuses[1]!.status).toBe('SENT');
  });

  it('conexão com WABA id inválido (400/100) é pulada: template válido na outra → envia por ela', async () => {
    // Incidente real de produção: uma conexão com businessAccountId errado
    // derrubava a campanha INTEIRA na pré-validação (FALHA_INTERNA) —
    // agora a conexão quebrada é pulada e a saudável envia.
    const { campaign, connections } = await seedScenario({
      connectionCount: 2,
      templateName: 'oferta_teste',
      templateLanguage: 'pt_BR',
      recipients: [{ phone: '5511900000101' }],
    });

    let posts = 0;
    stubGraph((url) => {
      if (url.includes('message_templates')) {
        if (url.includes(connections[0]!.businessAccountId)) {
          // WABA id que não existe para este token (o erro real da Meta).
          return jsonResponse(
            {
              error: {
                code: 100,
                message: `Unsupported get request. Object with ID '${connections[0]!.businessAccountId}' does not exist.`,
              },
            },
            400,
          );
        }
        if (url.includes(connections[1]!.businessAccountId)) {
          return jsonResponse({
            data: [
              {
                name: 'oferta_teste',
                status: 'APPROVED',
                category: 'MARKETING',
                language: 'pt_BR',
                components: [
                  {
                    type: 'BODY',
                    text: '🔥 {{1}}',
                    parameters: [{ type: 'text', text: '{{1}}' }],
                  },
                ],
              },
            ],
          });
        }
        return jsonResponse({ error: { message: 'waba inesperado' } }, 400);
      }
      if (!url.includes(connections[1]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      posts += 1;
      return jsonResponse({ messages: [{ id: `wamid_waba_ok_${runId}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1, failed: 0 });
    expect(posts).toBe(1); // enviou pela conexão saudável
    const stored = await prisma.campaignRecipient.findFirstOrThrow({
      where: { campaignId: campaign.id },
      select: { status: true, messageId: true },
    });
    expect(stored).toMatchObject({ status: 'SENT', messageId: `wamid_waba_ok_${runId}` });
  });

  it('TODAS as conexões com WABA id inválido → gate WABA_INVALIDO (mensagem honesta, não FALHA_INTERNA)', async () => {
    const { campaign } = await seedScenario({
      connectionCount: 2,
      templateName: 'oferta_teste',
      templateLanguage: 'pt_BR',
      recipients: [{ phone: '5511900000102' }],
    });

    stubGraph((url) => {
      if (url.includes('message_templates')) {
        return jsonResponse({ error: { code: 100, message: 'Unsupported get request.' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_never_${runId}` }] });
    });

    const promise = processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    await expect(promise).rejects.toMatchObject({ code: 'WABA_INVALIDO' });
    try {
      await promise;
    } catch (error) {
      expect((error as Error).message).toContain('reconecte');
    }

    // Esgotadas as tentativas, o processador converte o gate por destinatário.
    await failCampaignExhausted(campaign.id, 'WABA_INVALIDO');
    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(stored.status).toBe('FAILED');
    expect((await recipientStatus(campaign.id))[0]).toMatchObject({
      status: 'FAILED',
      error: 'WABA_INVALIDO',
    });
  });

  it('erro de infra (500) na pré-validação de UMA conexão → usa a outra (não derruba a campanha)', async () => {
    const { campaign, connections } = await seedScenario({
      connectionCount: 2,
      templateName: 'oferta_teste',
      templateLanguage: 'pt_BR',
      recipients: [{ phone: '5511900000103' }],
    });

    let posts = 0;
    stubGraph((url) => {
      if (url.includes('message_templates')) {
        if (url.includes(connections[0]!.businessAccountId)) {
          return jsonResponse({ error: { code: 1, message: 'erro interno' } }, 500);
        }
        return jsonResponse({
          data: [
            {
              name: 'oferta_teste',
              status: 'APPROVED',
              category: 'MARKETING',
              language: 'pt_BR',
              components: [
                {
                  type: 'BODY',
                  text: '🔥 {{1}}',
                  parameters: [{ type: 'text', text: '{{1}}' }],
                },
              ],
            },
          ],
        });
      }
      if (!url.includes(connections[1]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      posts += 1;
      return jsonResponse({ messages: [{ id: `wamid_infra_${runId}` }] });
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1, failed: 0 });
    expect(posts).toBe(1);
  });

  it('erro de infra na pré-validação de TODAS as conexões → gate SEM_CONEXAO_ATIVA (retryável)', async () => {
    const { campaign } = await seedScenario({
      connectionCount: 2,
      templateName: 'oferta_teste',
      templateLanguage: 'pt_BR',
      recipients: [{ phone: '5511900000104' }],
    });

    stubGraph((url) => {
      if (url.includes('message_templates')) {
        return jsonResponse({ error: { code: 1, message: 'erro interno' } }, 503);
      }
      return jsonResponse({ messages: [{ id: `wamid_never2_${runId}` }] });
    });

    await expect(
      processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 }),
    ).rejects.toMatchObject({ code: 'SEM_CONEXAO_ATIVA' });
  });

  it('#131026 na primeira conexão → tenta a PRÓXIMA conexão (não derruba o destinatário)', async () => {
    // Regressão: codes por destinatário faziam `break` na primeira conexão
    // — um número de teste na frente matava o envio pela conexão real.
    const { campaign, connections } = await seedScenario({
      connectionCount: 2,
      recipients: [{ phone: '5511900000105', inboundHoursAgo: 1 }],
    });

    let posts = 0;
    stubGraph((url) => {
      if (url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { code: 131026, message: 'not in allowed list' } }, 400);
      }
      if (url.includes(connections[1]!.phoneNumberId)) {
        posts += 1;
        return jsonResponse({ messages: [{ id: `wamid_fallback_${runId}` }] });
      }
      return jsonResponse({ error: { message: 'número inesperado' } }, 400);
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 1, failed: 0 });
    expect(posts).toBe(1);
    const stored = await prisma.campaignRecipient.findFirstOrThrow({
      where: { campaignId: campaign.id },
      select: { status: true, messageId: true },
    });
    expect(stored).toMatchObject({ status: 'SENT', messageId: `wamid_fallback_${runId}` });
  });

  it('#131026 em TODAS as conexões → FAILED NAO_ENTREGAVEL (último veredicto registrado)', async () => {
    const { campaign, connections } = await seedScenario({
      connectionCount: 2,
      recipients: [{ phone: '5511900000106', inboundHoursAgo: 1 }],
    });

    let posts = 0;
    stubGraph((url) => {
      if (
        url.includes(connections[0]!.phoneNumberId) ||
        url.includes(connections[1]!.phoneNumberId)
      ) {
        posts += 1;
        return jsonResponse({ error: { code: 131026, message: 'not in allowed list' } }, 400);
      }
      return jsonResponse({ error: { message: 'número inesperado' } }, 400);
    });

    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 0, failed: 1 });
    expect(posts).toBe(2); // tentou as duas conexões antes de desistir
    expect((await recipientStatus(campaign.id))[0]).toMatchObject({
      status: 'FAILED',
      error: 'NAO_ENTREGAVEL',
    });
  });

  it('template PENDING na Meta → gate TEMPLATE_INVALIDO (motivo honesto, nunca força envio)', async () => {
    const { campaign } = await seedScenario({
      templateName: 'oferta_teste',
      templateLanguage: 'pt_BR',
      recipients: [{ phone: '5511900000029' }],
    });

    let posts = 0;
    stubGraph((url) => {
      if (url.includes('message_templates')) {
        return jsonResponse({
          data: [
            {
              name: 'oferta_teste',
              status: 'PENDING', // ainda em análise na Meta — NÃO pode enviar
              category: 'MARKETING',
              language: 'pt_BR',
              components: [
                {
                  type: 'BODY',
                  text: '🔥 {{1}}',
                  parameters: [{ type: 'text', text: '{{1}}' }],
                },
              ],
            },
          ],
        });
      }
      posts += 1;
      return jsonResponse({ messages: [{ id: `wamid_pend_${runId}` }] });
    });

    const promise = processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    await expect(promise).rejects.toMatchObject({ code: 'TEMPLATE_INVALIDO' });
    try {
      await promise;
    } catch (error) {
      expect((error as Error).message).toContain('ainda em análise');
    }
    expect(posts).toBe(0); // nenhum envio tentado com template pendente

    // Esgotadas as tentativas, o processador converte o gate por destinatário.
    await failCampaignExhausted(campaign.id, 'TEMPLATE_INVALIDO');
    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(stored.status).toBe('FAILED');
    expect((await recipientStatus(campaign.id))[0]).toMatchObject({
      status: 'FAILED',
      error: 'TEMPLATE_INVALIDO',
    });
  });

  it('template com idioma diferente do escolhido → gate TEMPLATE_INVALIDO (não encontrado)', async () => {
    const { campaign } = await seedScenario({
      templateName: 'oferta_teste',
      templateLanguage: 'en_US',
      recipients: [{ phone: '5511900000030' }],
    });

    stubGraph((url) => {
      if (url.includes('message_templates')) {
        // A conta só tem o registro em pt_BR.
        return jsonResponse({
          data: [
            {
              name: 'oferta_teste',
              status: 'APPROVED',
              category: 'MARKETING',
              language: 'pt_BR',
              components: [
                {
                  type: 'BODY',
                  text: '🔥 {{1}}',
                  parameters: [{ type: 'text', text: '{{1}}' }],
                },
              ],
            },
          ],
        });
      }
      return jsonResponse({ messages: [{ id: `wamid_lang_${runId}` }] });
    });

    const promise = processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    await expect(promise).rejects.toMatchObject({ code: 'TEMPLATE_INVALIDO' });
    try {
      await promise;
    } catch (error) {
      expect((error as Error).message).toContain('não encontrado');
    }
  });

  it('destinatário sem telefone → FAILED TELEFONE_INVALIDO (nunca chega ao Graph)', async () => {
    const { campaign, connections } = await seedScenario({
      recipients: [{ phone: '5511900000016', inboundHoursAgo: 1 }],
    });
    await prisma.campaignRecipient.updateMany({
      where: { campaignId: campaign.id },
      data: { phone: null },
    });

    let calls = 0;
    stubGraph((url) => {
      calls += 1;
      if (!url.includes(connections[0]!.phoneNumberId)) {
        return jsonResponse({ error: { message: 'número inesperado' } }, 400);
      }
      return jsonResponse({ messages: [{ id: `wamid_null_${runId}` }] });
    });
    const result = await processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 });
    expect(result).toMatchObject({ status: 'SENT', sent: 0, failed: 1 });
    expect(calls).toBe(0);
    expect((await recipientStatus(campaign.id))[0]).toMatchObject({
      status: 'FAILED',
      error: 'TELEFONE_INVALIDO',
    });
  });

  it('gate de assinatura: sem assinatura ativa → CampaignGateError (retryável)', async () => {
    const { campaign } = await seedScenario({
      subscriptionStatus: 'CANCELED',
      recipients: [{ phone: '5511900000017', inboundHoursAgo: 1 }],
    });

    stubGraph(() => jsonResponse({ messages: [{ id: `wamid_gate_${runId}` }] }));
    await expect(processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 })).rejects.toThrow(
      'ASSINATURA_INATIVA',
    );
  });

  it('gate de conexão: nenhuma ACTIVE → CampaignGateError (retryável)', async () => {
    const { campaign } = await seedScenario({
      recipients: [{ phone: '5511900000018', inboundHoursAgo: 1 }],
    });
    await prisma.whatsAppConnection.deleteMany({ where: { tenantId: campaign.tenantId } });

    stubGraph(() => jsonResponse({ messages: [{ id: `wamid_gate2_${runId}` }] }));
    await expect(processWhatsAppCampaign(campaign.id, { now: NOW, pacingMs: 0 })).rejects.toThrow(
      'SEM_CONEXAO_ATIVA',
    );
  });

  it('failCampaignExhausted: campanha FAILED + PENDING → FAILED com o código do gate', async () => {
    const { campaign } = await seedScenario({
      recipients: [{ phone: '5511900000019', inboundHoursAgo: 1 }],
    });
    await prisma.campaign.update({ where: { id: campaign.id }, data: { status: 'SENDING' } });

    await failCampaignExhausted(campaign.id, 'ASSINATURA_INATIVA');

    const stored = await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } });
    expect(stored.status).toBe('FAILED');
    expect((await recipientStatus(campaign.id))[0]).toMatchObject({
      status: 'FAILED',
      error: 'ASSINATURA_INATIVA',
    });
  });

  it('loadWindowMap: inbound de 2h entra no mapa; de 25h fica fora', async () => {
    const { tenant } = await seedScenario({
      recipients: [
        { phone: '5511900000020', inboundHoursAgo: 2 },
        { phone: '5511900000021', inboundHoursAgo: 25 },
      ],
    });
    const contacts = await prisma.contact.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    expect(contacts).toHaveLength(2);

    expect(await loadWindowMap(tenant.id, [contacts[0]!.id], NOW)).toHaveProperty('size', 1);
    expect(await loadWindowMap(tenant.id, [contacts[1]!.id], NOW)).toHaveProperty('size', 0);
    // Avançar o relógio nunca REABRE a janela de um inbound antigo.
    const later = new Date(NOW.getTime() + 2 * 60 * 60 * 1000);
    expect(await loadWindowMap(tenant.id, [contacts[1]!.id], later)).toHaveProperty('size', 0);
    expect(await loadWindowMap(tenant.id, [contacts[0]!.id, contacts[1]!.id], NOW)).toHaveProperty(
      'size',
      1,
    );
  });
});
