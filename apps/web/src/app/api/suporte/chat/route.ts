import { NextResponse } from 'next/server';
import { supportChatRequestSchema } from '@smartatende/validation';

import { getClientIp, getCurrentUser } from '@/lib/auth';
import { runAgentTurn } from '@/lib/ai/agent-core';
import { logAiUsage } from '@/lib/ai/agent-store';
import { buildSupportSystemPrompt, SUPPORT_EMAIL } from '@/lib/ai/support-prompt';
import { FixedWindowRateLimitError, enforceFixedWindowRateLimit } from '@/lib/rate-limit';
import { listSupportFaqItems } from '@/lib/support-faq';

export const dynamic = 'force-dynamic';

/**
 * Chat de SUPORTE do SaaS (tira-dúvidas dos clientes da smartatende) —
 * conversa efêmera: nada é persistido (o estado vive no widget). Sem gate
 * de assinatura de propósito: o suporte é para TODOS os usuários do
 * painel E para visitantes da home (sem sessão — a IA responde do mesmo
 * jeito, com rate limit por IP). A IA responde só com a FAQ oficial
 * (SupportFaqItem, editada em /admin/faq) via systemPromptOverride; fora
 * dela, o próprio prompt orienta o canal humano (suporte@smartatende.com).
 * Custo contabilizado em AIUsage só para usuários logados (conversationId
 * null) — o uso anônimo não tem tenant para atribuir e é limitado pelo
 * rate limit por IP.
 */

const SUPPORT_CHAT_LIMIT = 30; // requisições por janela
const SUPPORT_CHAT_WINDOW_SECONDS = 10 * 60;

/** Agente fixo do suporte — com systemPromptOverride, serve só ao fallback. */
const SUPPORT_AGENT = {
  name: 'Suporte smartatende',
  personality: 'útil e clara',
  tone: 'claro e objetivo',
  language: 'pt-BR',
  objective: 'Tirar dúvidas dos clientes da smartatende com base na FAQ oficial do produto.',
  useEmojis: false,
  responseLength: 'medio' as const,
};

// Fallback honesto quando o LLM está fora: o canal humano do SaaS é o
// e-mail (o fallback genérico do agente cita "WhatsApp comercial", que é o
// canal do ATENDIMENTO dos clientes finais — não do suporte do produto).
const DEGRADED_MESSAGE = `Desculpe, estou temporariamente sem conexão para responder agora. Tente novamente em alguns instantes — se o problema continuar, escreva para ${SUPPORT_EMAIL}, que uma pessoa da equipe responde em até 1 dia útil.`;

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();

  // Rate limit: por usuário quando logado; por IP para visitantes da home
  // (getClientIp só é chamado no branch anônimo — anti-spoof de XFF).
  const rateLimitKey = user ? `suporte-chat:${user.id}` : `suporte-chat-ip:${await getClientIp()}`;
  try {
    await enforceFixedWindowRateLimit(
      rateLimitKey,
      SUPPORT_CHAT_LIMIT,
      SUPPORT_CHAT_WINDOW_SECONDS,
    );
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
  const parsed = supportChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Mensagens inválidas.' }, { status: 400 });
  }

  const faq = await listSupportFaqItems();
  const result = await runAgentTurn({
    agent: SUPPORT_AGENT,
    tenantName: 'smartatende',
    history: parsed.data.messages,
    systemPromptOverride: buildSupportSystemPrompt(
      faq.map((item) => ({ question: item.question, answer: item.answer })),
    ),
  });

  const content = result.degraded ? DEGRADED_MESSAGE : result.content;

  // Uso da IA contabilizado por tenant (spec §35) — o dono acompanha o
  // custo do suporte pelo mesmo caminho do chat de atendimento. Anônimo
  // (visitante da home) não tem tenant para atribuir: fica fora do
  // AIUsage, com o custo limitado pelo rate limit por IP.
  if (user && result.usage && result.model) {
    await logAiUsage({
      tenantId: user.tenant.id,
      userId: user.id,
      conversationId: null,
      model: result.model,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
    });
  }

  return NextResponse.json({ content, degraded: result.degraded });
}
