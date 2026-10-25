import { NextResponse } from 'next/server';
import { chatRequestSchema, uuidSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import {
  appendChatMessages,
  getOrCreateChatConversation,
  getOrCreateDefaultAgent,
  listChatMessages,
  logAiUsage,
  normalizeResponseLength,
} from '@/lib/ai/chat';
import { runAgentTurn } from '@/lib/ai/agent-core';
import { buildAgentToolSet, hasAgentKnowledge } from '@/lib/ai/agent-tools';
import { getCompanyProfile } from '@/lib/company-config-core';
import { FixedWindowRateLimitError, enforceFixedWindowRateLimit } from '@/lib/rate-limit';
import { hasActiveSubscription } from '@/lib/subscription';

export const dynamic = 'force-dynamic';

/**
 * Turno do chat de IA no painel (Fase 3) — a mesma técnica do projeto de
 * referência: valida entrada na borda (Zod), persiste conversa/mensagens
 * e devolve o turno SEM streaming. Gate de assinatura real no servidor
 * (403 honesto) e rate limit por usuário (spec §30). Se o LLM falhar,
 * a resposta é o fallback rule-based (degraded) — o usuário nunca fica
 * sem resposta e o erro real fica só no server log.
 */

const AI_CHAT_LIMIT = 60; // requisições por janela
const AI_CHAT_WINDOW_SECONDS = 10 * 60;

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  const hasSubscription = await hasActiveSubscription(user.tenant.id);
  if (!hasSubscription) {
    return NextResponse.json(
      {
        error:
          'O chat com IA está disponível apenas para planos assinados. Veja os planos no painel.',
      },
      { status: 403 },
    );
  }

  try {
    await enforceFixedWindowRateLimit(`ai-chat:${user.id}`, AI_CHAT_LIMIT, AI_CHAT_WINDOW_SECONDS);
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    throw error;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição não é JSON válido.' }, { status: 400 });
  }
  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Mensagens inválidas.' }, { status: 400 });
  }

  const lastUserMessage = [...parsed.data.messages].reverse().find((m) => m.role === 'user')!;

  const conversation = await getOrCreateChatConversation(
    user.tenant.id,
    user.id,
    parsed.data.conversationId ?? null,
    lastUserMessage.content,
  );
  const agent = await getOrCreateDefaultAgent(user.tenant.id, user.tenant.name);

  // Tools SÓ quando o tenant tem dados de negócio configurados — mesmo
  // gate do atendimento do WhatsApp (reply-core) para o preview do painel
  // bater com o comportamento real. Sem dados, o prompt ganha a instrução
  // dura de não improvisar informação da empresa.
  const hasKnowledge = await hasAgentKnowledge(user.tenant.id);
  const tools = hasKnowledge ? buildAgentToolSet(user.tenant.id) : undefined;

  // Perfil da empresa (configuração obrigatória) — mesmo fluxo do
  // atendimento do WhatsApp (melhor esforço: nunca derruba o turno).
  const companyProfile = await getCompanyProfile(user.tenant.id).catch((error) => {
    console.warn('[painel] falha ao ler perfil da empresa:', error);
    return null;
  });

  const result = await runAgentTurn({
    agent: { ...agent, responseLength: normalizeResponseLength(agent.responseLength) },
    tenantName: user.tenant.name,
    history: parsed.data.messages,
    ...(tools ? { tools } : {}),
    companyDataUnavailable: !hasKnowledge,
    ...(companyProfile ? { companyProfile } : {}),
  });

  const persisted = await appendChatMessages(
    user.tenant.id,
    user.id,
    conversation.id,
    lastUserMessage.content,
    result.content,
  );
  if (!persisted) {
    return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });
  }

  if (result.usage && result.model) {
    await logAiUsage({
      tenantId: user.tenant.id,
      userId: user.id,
      conversationId: conversation.id,
      model: result.model,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
    });
  }

  return NextResponse.json({
    content: result.content,
    conversationId: conversation.id,
    degraded: result.degraded,
  });
}

/**
 * Histórico REAL de uma conversa (para o client reabrir conversas da
 * lista). Anti-IDOR no servidor: mensagens de conversa de outro tenant
 * ou usuário nunca são devolvidas (listChatMessages → null → 404).
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }

  const hasSubscription = await hasActiveSubscription(user.tenant.id);
  if (!hasSubscription) {
    return NextResponse.json(
      {
        error:
          'O chat com IA está disponível apenas para planos assinados. Veja os planos no painel.',
      },
      { status: 403 },
    );
  }

  const url = new URL(request.url);
  const parsed = uuidSchema.safeParse(url.searchParams.get('conversationId'));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Conversa inválida.' }, { status: 400 });
  }

  const messages = await listChatMessages(user.tenant.id, user.id, parsed.data);
  if (!messages) {
    return NextResponse.json({ error: 'Conversa não encontrada.' }, { status: 404 });
  }

  return NextResponse.json({
    messages: messages.map((message) => ({
      id: message.id,
      role: message.role === 'USER' ? 'user' : 'assistant',
      content: message.content,
    })),
  });
}
