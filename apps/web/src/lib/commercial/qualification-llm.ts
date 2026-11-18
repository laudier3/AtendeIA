// ─── Análise de qualificação por LLM (Inteligência Comercial) ───────
// O modelo ANALISA o histórico real e devolve JSON estruturado com
// evidências (ids de mensagens) — nunca suposição como fato: evidências
// citadas são validadas contra a lista fornecida e o parse é defensivo.
// Puro em relação ao banco (provider injetado) — worker-safe.

import type { AiChatProvider } from '@/lib/ai/provider';
import type { TemperatureKey } from './stages';

const QUALIFICATION_PROMPT = `Você é um analista comercial que classifica o potencial de um contato de uma empresa brasileira a partir do histórico real de mensagens de WhatsApp.

Responda APENAS com JSON válido, sem markdown, neste formato:
{"temperature":"HOT|WARM|COLD","score":0,"probability":null,"signals":{"intent":"","need":"","interests":[],"objections":[],"urgency":""},"evidence":[{"messageId":"","quote":""}],"justification":""}

Regras:
- temperature: HOT = intenção/urgência clara de comprar ou agendar; WARM = interesse sem urgência; COLD = sem sinais de compra.
- score: número inteiro 0–100 refletindo a intensidade do sinal comercial.
- probability: probabilidade estimada de conversão entre 0 e 1 (ex.: 0.7); use null quando não houver dados suficientes.
- signals: intent = intenção principal; need = necessidade; interests = lista curta de interesses (máx. 5); objections = dúvidas/objeções citadas (máx. 5); urgency = "alta" | "media" | "baixa" | "nenhuma".
- evidence: até 5 itens; messageId TEM que ser um id da lista fornecida (nunca invente); quote = trecho CURTO e literal da mensagem (máx. 160 caracteres).
- justification: 1–3 frases em pt-BR explicando a classificação com base nas evidências.
- NUNCA invente compras, agendamentos ou dados que não estejam nas mensagens. Na dúvida, seja conservador.`;

export type QualificationSignals = {
  intent: string;
  need: string;
  interests: string[];
  objections: string[];
  urgency: string;
};

export type QualificationEvidence = {
  messageId: string;
  quote: string;
};

export type AiQualification = {
  temperature: TemperatureKey;
  score: number;
  probability: number | null;
  signals: QualificationSignals;
  evidence: QualificationEvidence[];
  justification: string;
};

export type AiQualificationAnalysis = {
  qualification: AiQualification;
  promptTokens: number;
  completionTokens: number;
};

function asString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function asStringArray(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.slice(0, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

/** Parse defensivo: shape estranho vira null — o caller cai nas regras. */
export function parseAiQualification(
  raw: unknown,
  allowedMessageIds: Set<string>,
): AiQualification | null {
  if (raw === null || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;

  const temperature =
    value['temperature'] === 'HOT' ||
    value['temperature'] === 'WARM' ||
    value['temperature'] === 'COLD'
      ? (value['temperature'] as TemperatureKey)
      : null;
  if (!temperature) return null;

  const rawScore = Number(value['score']);
  const score = Number.isFinite(rawScore) ? Math.min(100, Math.max(0, Math.round(rawScore))) : null;
  if (score === null) return null;

  const rawProbability = value['probability'];
  const probability =
    typeof rawProbability === 'number' && Number.isFinite(rawProbability)
      ? Math.min(1, Math.max(0, rawProbability))
      : null;

  const signalsRaw = (
    typeof value['signals'] === 'object' && value['signals'] !== null ? value['signals'] : {}
  ) as Record<string, unknown>;

  const evidenceRaw = Array.isArray(value['evidence']) ? value['evidence'] : [];
  const evidence: QualificationEvidence[] = evidenceRaw
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => ({
      messageId: asString(item['messageId'], 64),
      quote: asString(item['quote'], 160),
    }))
    // Evidência só vale com id REAL da lista coletada — nunca id forjado.
    .filter((item) => item.messageId.length > 0 && allowedMessageIds.has(item.messageId))
    .slice(0, 5);

  const justification = asString(value['justification'], 2000);
  if (!justification) return null;

  return {
    temperature,
    score,
    probability,
    signals: {
      intent: asString(signalsRaw['intent'], 500),
      need: asString(signalsRaw['need'], 500),
      interests: asStringArray(signalsRaw['interests'], 5, 120),
      objections: asStringArray(signalsRaw['objections'], 5, 120),
      urgency: asString(signalsRaw['urgency'], 20) || 'media',
    },
    evidence,
    justification,
  };
}

/**
 * Chama o LLM com o histórico do contato e devolve a qualificação validada
 * (null = falha de provider ou resposta inutilizável — o caller usa as
 * regras e registra honestamente).
 */
export async function analyzeQualificationWithAi(input: {
  provider: AiChatProvider;
  transcript: string;
  messageIds: string[];
  timeoutMs?: number;
}): Promise<AiQualificationAnalysis | null> {
  const response = await input.provider.chatCompletion({
    messages: [
      { role: 'system', content: QUALIFICATION_PROMPT },
      {
        role: 'user',
        content: `IDs das mensagens válidos para evidências:\n${input.messageIds.join('\n')}\n\nHistórico:\n${input.transcript}`,
      },
    ],
    temperature: 0.3,
    maxTokens: 900,
    timeoutMs: input.timeoutMs ?? 25_000,
  });

  const raw = response.content
    .trim()
    .replace(/^```json\s*/, '')
    .replace(/```$/, '')
    .trim();
  try {
    const qualification = parseAiQualification(
      JSON.parse(raw) as unknown,
      new Set(input.messageIds),
    );
    if (!qualification) return null;
    return {
      qualification,
      promptTokens: response.usage?.promptTokens ?? 0,
      completionTokens: response.usage?.completionTokens ?? 0,
    };
  } catch {
    return null;
  }
}

/** Resolve o modelo usado na chamada (para o AIUsage) — mesmo critério do
 * provider (agente sem modelo → env → default do provider). */
export function resolveQualificationModel(providerName: string): string {
  return process.env.AI_MODEL ?? (providerName === 'openai' ? 'gpt-4o-mini' : 'deepseek-chat');
}
