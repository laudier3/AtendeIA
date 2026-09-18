// ─── Camada de comandos do chat de WhatsApp (Fase 6) ─────────────
// Funções puras (sem banco/Next): detectam mensagens em formato de
// comando e resolvem resposta determinística ANTES da IA — a mesma
// ideia de camada pré-LLM do projeto de referência, mas aqui com
// conversa livre preservada: o que não parece comando segue para o
// agente conversar normalmente. Comandos não gastam tokens.

/** Comando customizado do tenant (linha AgentCommand ativa). */
export type CustomCommand = {
  name: string;
  /** Mostrada no menu; comando sem descrição fica oculto da lista. */
  description?: string | null;
  response: string;
};

export type CommandResolution =
  { type: 'reply'; body: string } | { type: 'not-found'; body: string } | { type: 'not-command' };

/** Resposta padrão para comando não reconhecido (customizável por tenant
 * fica para a UI futura — ponto de extensão documentado na arquitetura). */
export const DEFAULT_NOT_FOUND_TEXT =
  'Comando não encontrado. Envie /menu para ver os comandos disponíveis.';

/**
 * Palavras nuas reservadas: ditas sozinhas, são tratadas como tentativa
 * de comando mesmo sem "/". Palavras naturais de conversa ("preços",
 * "cancelar") ficam FORA da lista — são perguntas legítimas para a IA.
 */
export const RESERVED_BARE_WORDS: readonly string[] = [
  'menu',
  'ajuda',
  'comandos',
  'help',
  'inicio',
  'start',
  'opcoes',
] as const;

/** Normaliza para comparação: trim, lowercase, sem acentos (NFD). */
export function normalizeCommandText(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .normalize('NFD')
      // U+0300–U+036F: diacríticos combinantes resultantes da decomposição.
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
  );
}

/** Palavra única nua: letras/números/hífen, sem espaços. */
const BARE_WORD_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;

type BuiltinCommand = {
  name: string;
  description: string;
  /** Resposta fixa; ausente em comandos de resposta composta (menu). */
  response?: string;
};

/** Built-ins do código — funcionam sem seed. Linha do tenant com o
 * mesmo nome SOBREPÕE o built-in. */
export const BUILTIN_COMMANDS: readonly BuiltinCommand[] = [
  { name: 'menu', description: 'Ver todos os comandos' },
  { name: 'comandos', description: 'Ver todos os comandos' },
  {
    name: 'ajuda',
    description: 'Como usar o atendimento',
    response:
      'Você pode conversar comigo normalmente, perguntando sobre serviços, preços e horários. Também pode usar comandos — envie /menu para ver a lista. Se preferir falar com uma pessoa, é só pedir que eu chamo um atendente.',
  },
] as const;

/** Resposta composta do menu: built-ins + comandos do tenant com descrição. */
export function buildMenuResponse(customCommands: readonly CustomCommand[]): string {
  const lines = BUILTIN_COMMANDS.map((command) => `/${command.name} — ${command.description}`);
  for (const command of customCommands) {
    const description = command.description?.trim();
    if (!description) continue; // comando oculto do menu (ainda executável)
    lines.push(`/${command.name} — ${description}`);
  }
  lines.push('');
  lines.push('Você também pode conversar comigo normalmente a qualquer momento.');
  return lines.join('\n');
}

/**
 * Detecta "parece comando" na mensagem já normalizada. Dois sinais:
 * 1) prefixo "/" (forte) — toda mensagem começando com "/" é tentativa;
 * 2) palavra única nua (fraco) — só se for nome de comando conhecido
 *    (built-in ou do tenant) ou palavra reservada.
 */
export function isCommandShaped(
  normalized: string,
  customCommands: readonly CustomCommand[],
): boolean {
  if (normalized.startsWith('/')) return true;
  if (!BARE_WORD_RE.test(normalized)) return false;

  const knownNames = new Set<string>([
    ...BUILTIN_COMMANDS.map((command) => command.name),
    ...customCommands.map((command) => normalizeCommandText(command.name)),
  ]);
  return knownNames.has(normalized) || RESERVED_BARE_WORDS.includes(normalized);
}

/**
 * Resolve a mensagem: resposta de comando conhecido, "comando não
 * encontrado" (formato de comando, nome desconhecido) ou não-comando
 * (segue para a IA). O texto de entrada vem cru; a normalização é interna.
 */
export function resolveCommand(
  text: string,
  customCommands: readonly CustomCommand[],
): CommandResolution {
  const normalized = normalizeCommandText(text);
  if (!isCommandShaped(normalized, customCommands)) return { type: 'not-command' };

  const name = normalized.startsWith('/') ? (normalized.slice(1).split(' ')[0] ?? '') : normalized;
  if (!name) return { type: 'not-found', body: DEFAULT_NOT_FOUND_TEXT };

  // Comando do tenant primeiro (sobrepõe built-in de mesmo nome).
  const custom = customCommands.find((command) => normalizeCommandText(command.name) === name);
  if (custom) return { type: 'reply', body: custom.response };

  const builtin = BUILTIN_COMMANDS.find((command) => command.name === name);
  if (builtin) {
    const body = builtin.response ?? buildMenuResponse(customCommands);
    return { type: 'reply', body };
  }

  return { type: 'not-found', body: DEFAULT_NOT_FOUND_TEXT };
}
