/**
 * Formatação de mensagens — módulo PURO (client e server).
 *
 * 1. `parseInlineFormatting`: converte o markdown usado pela IA
 *    (**negrito**, *itálico*, ~riscado~, quebras de linha) em tokens
 *    seguros para React — NUNCA via dangerouslySetInnerHTML (corpo de
 *    mensagem é conteúdo do usuário/LLM, não confiável).
 * 2. `toWhatsAppFormatting`: traduz o markdown da IA para a formatação
 *    nativa do WhatsApp (*negrito*, _itálico_, ~riscado~) — o cliente no
 *    WhatsApp nunca vê asteriscos duplos crus.
 */

export type FormatToken = {
  text: string;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  lineBreak: boolean;
};

/** '**texto**' → bold; '*texto*' → itálico; '~texto~' → riscado.
 * Um único par de asteriscos antes de palavra sem fechamento é tratado
 * como literal (não quebra texto comum tipo "2*2=4"). */
export function parseInlineFormatting(text: string): FormatToken[] {
  const tokens: FormatToken[] = [];
  const lines = text.split('\n');
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex] ?? '';
    if (lineIndex > 0) {
      tokens.push({ text: '', bold: false, italic: false, strike: false, lineBreak: true });
    }
    const parts = splitLine(line);
    for (const part of parts) tokens.push(part);
  }
  return tokens;
}

function splitLine(line: string): FormatToken[] {
  const tokens: FormatToken[] = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*\n]+\*|~[^~\n]+~)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(plainToken(line.slice(lastIndex, match.index)));
    }
    const raw = match[0];
    if (raw.startsWith('**')) {
      tokens.push({
        text: raw.slice(2, -2),
        bold: true,
        italic: false,
        strike: false,
        lineBreak: false,
      });
    } else if (raw.startsWith('~')) {
      tokens.push({
        text: raw.slice(1, -1),
        bold: false,
        italic: false,
        strike: true,
        lineBreak: false,
      });
    } else {
      tokens.push({
        text: raw.slice(1, -1),
        bold: false,
        italic: true,
        strike: false,
        lineBreak: false,
      });
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < line.length) {
    tokens.push(plainToken(line.slice(lastIndex)));
  }
  return tokens;
}

function plainToken(text: string): FormatToken {
  return { text, bold: false, italic: false, strike: false, lineBreak: false };
}

/** Markdown da IA → formatação nativa do WhatsApp Cloud API.
 * Uma ÚNICA passada (a saída não é reprocessada): **bold**→*bold*,
 * __sublinhado__→_sublinhado_, *itálico*→_itálico_, ~riscado~ permanece. */
export function toWhatsAppFormatting(text: string): string {
  return text.replace(
    /\*\*([^*]+)\*\*|__([^_]+)__|(?<!\*)\*([^*\n]+)\*(?!\*)/g,
    (
      _match,
      bold: string | undefined,
      underline: string | undefined,
      italic: string | undefined,
    ) => {
      if (bold !== undefined) return `*${bold}*`;
      if (underline !== undefined) return `_${underline}_`;
      return `_${italic ?? ''}_`;
    },
  );
}
