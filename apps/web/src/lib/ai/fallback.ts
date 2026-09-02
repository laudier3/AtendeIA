// ─── Fallback rule-based do chat de IA ──────────────────────────
// Respostas determinísticas por regex quando o LLM está fora do ar — a
// mesma técnica do projeto de referência: o usuário nunca fica sem
// resposta e a indisponibilidade é dita honestamente. Função pura.

const DEFAULT_FALLBACK =
  'Desculpe, estou temporariamente indisponível para responder agora. Tente novamente em alguns instantes — se o problema continuar, fale com nosso suporte pelo WhatsApp comercial.';

/**
 * Gera uma resposta de fallback para a última mensagem do usuário.
 * Reconhece intenções simples (saudação, agradecimento, despedida) e,
 * fora delas, informa a indisponibilidade de forma honesta.
 */
export function generateAgentFallbackReply(lastUserMessage: string, agentName: string): string {
  const text = lastUserMessage.trim().toLowerCase();
  const words = text.split(/\s+/).length;

  if (words <= 3 && /^(oi|ol[aá]|bom dia|boa tarde|boa noite|e a[ií]|tudo bem)/.test(text)) {
    return `Olá! Eu sou ${agentName}. Estou temporariamente sem conexão com minha central de respostas, mas já volto — tente novamente em instantes.`;
  }
  if (/obrigad[ao]|valeu|agradec/.test(text)) {
    return 'Por nada! Estou temporariamente sem conexão com minha central de respostas — tente novamente em instantes.';
  }
  if (/^(tchau|at[eé] mais|at[eé] logo|falou|flw)/.test(text)) {
    return 'Até logo! Se precisar, estou por aqui assim que minha conexão for restabelecida.';
  }

  return DEFAULT_FALLBACK;
}
