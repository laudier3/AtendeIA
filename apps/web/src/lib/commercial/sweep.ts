// ─── Sweep comercial (motor periódico — worker-safe) ───────────────
// O único scheduler do servidor é o BullMQ: um job recorrente (15 min)
// roda ESTE módulo. Ele: (1) fecha o ciclo de follow-ups respondidos;
// (2) expira rascunhos sem decisão; (3) re-enfileira follow-ups APROVADOS
// aguardando (janela/conexão reaberta); (4) propõe follow-ups para
// oportunidades óbvias (com LLM, limitado por tenant/dia); (5) enfileira
// a qualificação diária de contatos (por tenant, job idempotente por dia).

import { prisma } from '@smartatende/database';

import { getEnv, QUEUES } from '@smartatende/config';
import { Queue } from 'bullmq';
import { createRedisConnection } from '@/lib/redis';
import { qualifyContact } from './qualification';
import {
  ACTIVE_FOLLOWUP_STATUSES,
  approveFollowUp,
  expireStaleFollowUpDrafts,
  proposeFollowUp,
  recordFollowUpReply,
  FOLLOWUP_LIMITS,
} from './follow-up-core';
import { enqueueFollowUpNow, removeStaleFollowUpJob } from './follow-up-queue';
import { tenantHasActiveSubscription } from '@/lib/subscription-core';
import { loadWindowMap } from '@/lib/whatsapp/campaign-core';
import { canAutoExecute } from '@/lib/autonomy/autonomy';

export type CommercialSweepResult = {
  replies: number;
  expiredDrafts: number;
  reenqueuedFollowUps: number;
  proposals: number;
  qualifyJobs: number;
  tenantsScanned: number;
};

const MAX_TENANTS_PER_SWEEP = 100;
const MAX_PROPOSALS_PER_TENANT = 3;
const MAX_ACTIVE_TENANT_FOLLOWUPS = 20;
/** Uma rodada de propostas por tenant por dia (evita inundar o sino). */
const PROPOSAL_WINDOW_MS = 24 * 60 * 60 * 1000;

let commercialQueue: Queue<{ tenantId: string; date: string }> | null = null;

function getCommercialQueue(): Queue<{ tenantId: string; date: string }> {
  commercialQueue ??= new Queue<{ tenantId: string; date: string }>(QUEUES.commercial, {
    connection: createRedisConnection(getEnv().REDIS_URL),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: 200,
      removeOnFail: 200,
    },
  });
  return commercialQueue;
}

/** Tenants elegíveis: assinatura ativa (ACTIVE/PAST_DUE/TRIALING). */
async function listEligibleTenants(): Promise<string[]> {
  const tenants = await prisma.tenant.findMany({
    where: {
      subscription: { some: { status: { in: ['ACTIVE', 'PAST_DUE', 'TRIALING'] } } },
    },
    select: { id: true },
    take: MAX_TENANTS_PER_SWEEP,
  });
  return tenants.map((tenant) => tenant.id);
}

/**
 * (2+3) Follow-ups SENT aguardando resposta e APPROVED aguardando envio.
 * Exportado para os testes de integração (o sweep completo varre TODOS os
 * tenants — a composição vive em runCommercialSweep).
 */
export async function sweepFollowUps(): Promise<{
  replies: number;
  reenqueued: number;
  expired: number;
}> {
  // Respondidos: SENT + inbound posterior ao envio → REPLIED + re-qualifica.
  const sent = await prisma.followUp.findMany({
    where: { status: 'SENT', repliedAt: null },
    select: { id: true, tenantId: true },
    take: 50,
  });
  let replies = 0;
  for (const followUp of sent) {
    try {
      if (await recordFollowUpReply(followUp.tenantId, followUp.id)) replies++;
    } catch (error) {
      console.warn('[commercial] falha ao registrar resposta de follow-up:', error);
    }
  }

  // Aprovados aguardando: janela reaberta? conexão voltou? → re-enfileira.
  const waiting = await prisma.followUp.findMany({
    where: { status: 'APPROVED' },
    select: {
      id: true,
      tenantId: true,
      contactId: true,
      templateName: true,
      statusError: true,
    },
    take: 100,
  });
  let reenqueued = 0;
  const now = new Date();
  for (const followUp of waiting) {
    try {
      // Sem template e fora da janela → ainda não (nova interação reabre).
      if (!followUp.templateName) {
        const windowMap = await loadWindowMap(followUp.tenantId, [followUp.contactId], now);
        if (!windowMap.has(followUp.contactId)) continue;
      }
      if (!(await tenantHasActiveSubscription(followUp.tenantId))) continue;
      await removeStaleFollowUpJob(followUp.id);
      if (await enqueueFollowUpNow(followUp.id)) reenqueued++;
    } catch (error) {
      console.warn('[commercial] falha ao re-enfileirar follow-up:', error);
    }
  }

  const expired = await expireStaleFollowUpDrafts(now);
  return { replies, reenqueued, expired };
}

/**
 * (4) Propostas de follow-up para oportunidades óbvias. Só contatos com
 * conversa parada há >24h em etapa de oportunidade, sem follow-up ativo,
 * sem envio recente e sem opt-out. Limitado por tenant (3/rodada + 1
 * rodada/dia) — a IA propõe, o dono aprova. Exportado para os testes.
 */
export async function sweepProposals(tenantIds: string[]): Promise<number> {
  let proposals = 0;
  const now = new Date();
  const cutoff = new Date(now.getTime() - PROPOSAL_WINDOW_MS);

  for (const tenantId of tenantIds) {
    try {
      // Uma rodada por dia: já propôs nas últimas 24h → pula.
      const lastProposal = await prisma.aiDecision.findFirst({
        where: {
          tenantId,
          agent: 'COMMERCIAL',
          kind: 'follow_up_proposed',
          createdAt: { gt: cutoff },
        },
        select: { id: true },
      });
      if (lastProposal) continue;

      const activeCount = await prisma.followUp.count({
        where: { tenantId, status: { in: ACTIVE_FOLLOWUP_STATUSES } },
      });
      if (activeCount >= MAX_ACTIVE_TENANT_FOLLOWUPS) continue;

      // Contatos em oportunidade com última mensagem INBOUND > 24h.
      const candidates = await prisma.contact.findMany({
        where: {
          tenantId,
          commercialStage: { in: ['INTERESTED', 'NEGOTIATING', 'RECOVERABLE'] },
          phone: { not: null },
          followUps: {
            none: {
              OR: [
                { status: { in: ACTIVE_FOLLOWUP_STATUSES } },
                { status: 'SENT', sentAt: { gt: cutoff } },
              ],
            },
          },
          conversations: {
            some: { deletedAt: null, messages: { some: { direction: 'INBOUND' } } },
          },
        },
        select: {
          id: true,
          commercialStage: true,
          conversations: {
            where: { deletedAt: null },
            select: {
              messages: {
                orderBy: { createdAt: 'desc' },
                take: 1,
                select: { direction: true, createdAt: true },
              },
            },
          },
        },
        take: MAX_PROPOSALS_PER_TENANT * 3,
      });

      const stale = candidates.filter((contact) => {
        const last = contact.conversations
          .flatMap((conversation) => conversation.messages)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
        return (
          last &&
          last.direction === 'INBOUND' &&
          now.getTime() - last.createdAt.getTime() > PROPOSAL_WINDOW_MS
        );
      });

      for (const contact of stale.slice(0, MAX_PROPOSALS_PER_TENANT)) {
        const result = await proposeFollowUp(tenantId, contact.id, {
          kind: contact.commercialStage === 'RECOVERABLE' ? 'RECOVERY' : 'REENGAGEMENT',
        });
        if (!result.ok) continue;
        proposals++;

        // Nível AUTONOMOUS: o motor aprova e envia SOZINHO, dentro dos
        // limites (habilitado, sem kill switch, horário permitido, teto
        // diário) — os gates de Meta/janela/opt-out continuam valendo no
        // pipeline. Qualquer limite falho deixa DRAFT para o dono.
        const auto = await canAutoExecute(tenantId, { level: 'AUTONOMOUS', now });
        if (auto.ok) {
          try {
            await approveFollowUp(tenantId, result.followUpId, null, now, { actor: 'autonomy' });
          } catch (error) {
            console.warn('[commercial] falha na auto-aprovação de follow-up:', error);
          }
        }
      }
    } catch (error) {
      console.warn(`[commercial] falha na varredura de propostas do tenant:`, error);
    }
  }
  return proposals;
}

/**
 * (5) Enfileira a qualificação diária por tenant (jobId por tenant+dIA —
 * idempotente; o processador roda regras para todos + IA para os top-N).
 */
async function sweepQualificationJobs(tenantIds: string[]): Promise<number> {
  const date = new Date().toISOString().slice(0, 10);
  let enqueued = 0;
  for (const tenantId of tenantIds) {
    try {
      const hasMessages = await prisma.message.findFirst({
        where: { conversation: { tenantId, deletedAt: null }, deletedAt: null },
        select: { id: true },
      });
      if (!hasMessages) continue;
      await getCommercialQueue().add(
        'qualify-tenant',
        { tenantId, date },
        { jobId: `commercial:qualify:${tenantId}:${date}` },
      );
      enqueued++;
    } catch (error) {
      console.warn('[commercial] falha ao enfileirar qualificação:', error);
    }
  }
  return enqueued;
}

/**
 * Roda a varredura completa (chamado pelo job recorrente). Nunca lança —
 * cada etapa é independente e o próximo tick recupera o que falhou.
 */
export async function runCommercialSweep(): Promise<CommercialSweepResult> {
  const tenants = await listEligibleTenants();
  const followUps = await sweepFollowUps();
  const proposals = await sweepProposals(tenants);
  const qualifyJobs = await sweepQualificationJobs(tenants);
  return {
    replies: followUps.replies,
    expiredDrafts: followUps.expired,
    reenqueuedFollowUps: followUps.reenqueued,
    proposals,
    qualifyJobs,
    tenantsScanned: tenants.length,
  };
}

// ─── Processamento da qualificação diária (job por tenant) ──────────

/** Contatos do tenant por dia: regras para TODOS, IA para os top-N mais
 * recentes (custo limitado). Nunca lança por contato — falha de um não
 * derruba a fila. */
export async function runTenantQualification(
  tenantId: string,
  now: Date = new Date(),
): Promise<{ rules: number; ai: number }> {
  const lastCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const contacts = await prisma.contact.findMany({
    where: {
      tenantId,
      conversations: { some: { deletedAt: null, messages: { some: {} } } },
      OR: [{ lastQualifiedAt: null }, { lastQualifiedAt: { lt: lastCutoff } }],
    },
    select: { id: true },
    orderBy: { updatedAt: 'desc' },
    take: 40,
  });

  const aiCandidates = contacts.slice(0, 8);
  let rules = 0;
  let ai = 0;

  for (const contact of contacts) {
    try {
      const result = await qualifyContact(tenantId, contact.id, {
        useAi: aiCandidates.includes(contact),
        persistOnlyOnChange: true,
        now,
      });
      if (result.source === 'NONE') continue;
      if (result.source === 'AI') ai++;
      else rules++;
    } catch (error) {
      console.warn('[commercial] falha na qualificação de contato:', error);
    }
  }
  return { rules, ai };
}

// Re-export para o processador do worker enxergar os limites usados no
// teste de sweep (constantes num lugar só).
export { FOLLOWUP_LIMITS };
