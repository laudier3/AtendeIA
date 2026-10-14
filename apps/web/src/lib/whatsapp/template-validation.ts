// ─── Validação do template aprovado na Meta (auditoria Fase 9) ─────
// Puro (worker-safe, sem server-only/next/*): decide se um template
// devolvido pelo Graph pode ser usado pelo envio de campanha. Regras
// alinhadas com a política da Meta e com o contrato do envio:
//   - precisa existir na conta WABA e estar APPROVED (pausado/rejeitado/
//     desabilitado nunca envia — a Meta rejeita e a política proíbe
//     "forçar");
//   - categoria MARKETING (o conteúdo da campanha é promoção — template
//     UTILITY/AUTHENTICATION seria uso incompatível com a categoria);
//   - idioma do registro precisa casar com o selecionado no painel;
//   - o formato precisa ser EXATAMENTE o que o envio preenche: um único
//     componente body com 1 parâmetro de texto ({{1}}) e NENHUM outro
//     componente com parâmetro (header/buttons parametrizados não são
//     preenchidos pelo envio — a Meta rejeitaria na hora H).

import type { MetaMessageTemplate } from '@/lib/whatsapp/graph';

export type TemplateValidation = { ok: true } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** true quando o componente não exige nenhum parâmetro. */
function componentHasNoParams(component: unknown): boolean {
  if (!isRecord(component)) return false;
  const parameters = component['parameters'];
  return parameters === undefined || (Array.isArray(parameters) && parameters.length === 0);
}

/** true quando o componente é body com EXATAMENTE 1 parâmetro de texto. */
function isSingleTextBody(component: unknown): boolean {
  if (!isRecord(component)) return false;
  if (component['type'] !== 'BODY') return false;
  const parameters = component['parameters'];
  if (!Array.isArray(parameters) || parameters.length !== 1) return false;
  const first = parameters[0];
  return isRecord(first) && first['type'] === 'text';
}

/**
 * Valida o template (já filtrado por nome+idioma pelo caller) contra o
 * contrato do envio. Reason em português para mensagem honesta ao dono.
 */
export function validateMarketingTemplate(
  template: MetaMessageTemplate | undefined,
): TemplateValidation {
  if (!template) {
    return {
      ok: false,
      reason:
        'não encontrado na conta WhatsApp Business (nome e idioma precisam casar exatamente com a Meta).',
    };
  }
  if (template.status !== 'APPROVED') {
    const label =
      template.status === 'PENDING'
        ? 'ainda em análise'
        : template.status === 'PAUSED'
          ? 'pausado por baixa qualidade'
          : template.status === 'DISABLED'
            ? 'desabilitado pela Meta'
            : `com status ${template.status}`;
    return {
      ok: false,
      reason: `não está aprovado (${label}). Aprove o template na Meta antes de agendar.`,
    };
  }
  if (template.category !== 'MARKETING') {
    return {
      ok: false,
      reason: `tem categoria ${template.category} — campanhas de oferta exigem template de MARKETING (a Meta audita a categoria pelo conteúdo).`,
    };
  }

  const components = Array.isArray(template.components) ? template.components : [];
  const bodyParams = components.filter(isSingleTextBody).length;
  const singleTextBody = bodyParams === 1;
  const otherComponentsOk = components
    .filter((component) => !isSingleTextBody(component))
    .every(componentHasNoParams);
  if (!singleTextBody || !otherComponentsOk) {
    return {
      ok: false,
      reason:
        'não tem o formato que a campanha preenche: o corpo precisa ter exatamente 1 parâmetro {{1}} de texto e nenhum outro componente pode ter parâmetros.',
    };
  }
  return { ok: true };
}
