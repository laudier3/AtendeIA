// ─── Único ponto HTTP para o Resend ──────────────────────────────
// Sem SDK: fetch com AbortController (timeout), erros por status
// sanitizados — mesma técnica do cliente de IA (lib/ai/openai-compatible.ts).
// Nunca logar Authorization, corpo ou payload: mensagens de erro são fixas
// por status (spec §31). Sem `server-only`: importado pelo bundle do worker.

const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const DEFAULT_TIMEOUT_MS = 15000;

/** Erro de API do Resend com o status HTTP (0 = timeout local). */
export class ResendApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ResendApiError';
    this.status = status;
  }
}

export interface ResendSendParams {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
}

/** Mensagens fixas por status — o corpo da resposta nunca é logado/guardado. */
function resendErrorMessage(status: number): string {
  if (status === 401) return 'Chave da API do Resend inválida (401)';
  if (status === 403) return 'Sem permissão para enviar via Resend (403)';
  if (status === 422) {
    return 'Requisição rejeitada pelo Resend (422) — verifique domínio e remetente verificados';
  }
  if (status === 429) return 'Limite de envios do Resend atingido (429)';
  if (status >= 500) return `Servidor do Resend indisponível (${status})`;
  return `Falha no envio via Resend (${status})`;
}

/** Envia um e-mail transacional e devolve o id do provedor. */
export async function sendViaResend(params: ResendSendParams): Promise<{ id: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

  try {
    const res = await fetch(RESEND_EMAILS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        from: params.from,
        to: [params.to],
        subject: params.subject,
        html: params.html,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new ResendApiError(res.status, resendErrorMessage(res.status));
    }

    const json = (await res.json().catch(() => ({}))) as { id?: string };
    if (!json.id) {
      throw new ResendApiError(res.status, 'Resposta do Resend sem id de envio');
    }
    return { id: json.id };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new ResendApiError(
        0,
        `O Resend excedeu o tempo limite de ${DEFAULT_TIMEOUT_MS / 1000}s`,
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
