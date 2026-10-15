// ─── Emojis — curadoria e utilidades puras ─────────────────────────
// Grade curada (sem dependência nova) para o seletor visual dos campos
// de texto do painel. Cada emoji tem rótulo PT para busca e acessibilidade.
// Tudo aqui é puro e testável: filtro insensível a acento/caixa e a
// inserção com cursor (surrogate pairs contam como UMA unidade).

export type EmojiEntry = { char: string; label: string };

export const EMOJI_CATEGORIES: Array<{ title: string; emojis: EmojiEntry[] }> = [
  {
    title: 'Sorrisos e rostos',
    emojis: [
      { char: '😀', label: 'sorriso' },
      { char: '😁', label: 'sorriso dentado' },
      { char: '😂', label: 'chorando de rir' },
      { char: '🤣', label: 'rolando de rir' },
      { char: '😊', label: 'sorrindo' },
      { char: '😍', label: 'apaixonado' },
      { char: '🥰', label: 'amor' },
      { char: '😘', label: 'beijo' },
      { char: '😎', label: 'estiloso' },
      { char: '🤩', label: 'encantado' },
      { char: '🥳', label: 'festa' },
      { char: '😅', label: 'aliviado' },
      { char: '🙂', label: 'leve sorriso' },
      { char: '😉', label: 'piscadela' },
      { char: '😇', label: 'anjo' },
      { char: '🤗', label: 'abraço' },
      { char: '🤔', label: 'pensando' },
      { char: '🤨', label: 'desconfiado' },
      { char: '😴', label: 'sono' },
      { char: '🥱', label: 'bocejo' },
      { char: '😢', label: 'triste' },
      { char: '😭', label: 'chorando' },
      { char: '😱', label: 'assustado' },
      { char: '🤯', label: 'explodindo a cabeça' },
    ],
  },
  {
    title: 'Gestos e mãos',
    emojis: [
      { char: '👍', label: 'joinha' },
      { char: '👎', label: 'polegar para baixo' },
      { char: '👏', label: 'palmas' },
      { char: '🙌', label: 'comemoração' },
      { char: '🤝', label: 'aperto de mãos' },
      { char: '🙏', label: 'obrigado' },
      { char: '💪', label: 'força' },
      { char: '✌️', label: 'paz e amor' },
      { char: '🤞', label: 'dedos cruzados' },
      { char: '👌', label: 'ok' },
      { char: '🤟', label: 'amor ao rock' },
      { char: '✊', label: 'punho' },
      { char: '👋', label: 'oi' },
      { char: '🤙', label: 'telefone na mão' },
    ],
  },
  {
    title: 'Corações',
    emojis: [
      { char: '❤️', label: 'coração vermelho' },
      { char: '🧡', label: 'coração laranja' },
      { char: '💛', label: 'coração amarelo' },
      { char: '💚', label: 'coração verde' },
      { char: '💙', label: 'coração azul' },
      { char: '💜', label: 'coração roxo' },
      { char: '🖤', label: 'coração preto' },
      { char: '🤍', label: 'coração branco' },
      { char: '💖', label: 'coração brilhante' },
      { char: '💗', label: 'coração crescendo' },
      { char: '💕', label: 'dois corações' },
      { char: '💞', label: 'corações girando' },
      { char: '💘', label: 'coração flechado' },
      { char: '💝', label: 'coração de presente' },
    ],
  },
  {
    title: 'Ofertas e negócios',
    emojis: [
      { char: '🛍️', label: 'sacolas de compras' },
      { char: '🛒', label: 'carrinho' },
      { char: '🎁', label: 'presente' },
      { char: '🎉', label: 'confete' },
      { char: '🎊', label: 'celebração' },
      { char: '⭐', label: 'estrela' },
      { char: '🌟', label: 'estrela brilhante' },
      { char: '✨', label: 'brilhos' },
      { char: '🔥', label: 'fogo' },
      { char: '⚡', label: 'raio' },
      { char: '💥', label: 'explosão' },
      { char: '💰', label: 'dinheiro' },
      { char: '💳', label: 'cartão' },
      { char: '💸', label: 'dinheiro voando' },
      { char: '🏷️', label: 'etiqueta de preço' },
      { char: '📣', label: 'megafone' },
      { char: '✅', label: 'check verde' },
      { char: '❌', label: 'xis vermelho' },
      { char: '⚠️', label: 'aviso' },
      { char: '❗', label: 'exclamação' },
      { char: '❓', label: 'interrogação' },
      { char: '💯', label: 'cem por cento' },
      { char: '🥇', label: 'medalha de ouro' },
      { char: '🏆', label: 'troféu' },
    ],
  },
  {
    title: 'Horários e agenda',
    emojis: [
      { char: '⏰', label: 'despertador' },
      { char: '⏳', label: 'ampulheta' },
      { char: '📅', label: 'calendário' },
      { char: '📆', label: 'calendário destacável' },
      { char: '🗓️', label: 'agenda' },
      { char: '📌', label: 'alfinete' },
      { char: '📍', label: 'marcador de local' },
      { char: '🕐', label: 'relógio' },
    ],
  },
  {
    title: 'Comida e bebida',
    emojis: [
      { char: '🍕', label: 'pizza' },
      { char: '🍔', label: 'hambúrguer' },
      { char: '🍟', label: 'batata frita' },
      { char: '🌭', label: 'cachorro-quente' },
      { char: '☕', label: 'café' },
      { char: '🧁', label: 'cupcake' },
      { char: '🍰', label: 'bolo' },
      { char: '🎂', label: 'bolo de aniversário' },
      { char: '🍫', label: 'chocolate' },
      { char: '🍬', label: 'bala' },
      { char: '🍎', label: 'maçã' },
      { char: '🍇', label: 'uva' },
      { char: '🍓', label: 'morango' },
      { char: '🍉', label: 'melancia' },
      { char: '🍋', label: 'limão' },
      { char: '🥑', label: 'abacate' },
    ],
  },
  {
    title: 'Animais e natureza',
    emojis: [
      { char: '🐶', label: 'cachorro' },
      { char: '🐱', label: 'gato' },
      { char: '🐰', label: 'coelho' },
      { char: '🦊', label: 'raposa' },
      { char: '🐻', label: 'urso' },
      { char: '🐼', label: 'panda' },
      { char: '🦁', label: 'leão' },
      { char: '🐸', label: 'sapo' },
      { char: '🐦', label: 'pássaro' },
      { char: '🦋', label: 'borboleta' },
      { char: '🐝', label: 'abelha' },
      { char: '🌸', label: 'flor de cerejeira' },
      { char: '🌺', label: 'hibisco' },
      { char: '🌻', label: 'girassol' },
      { char: '🍀', label: 'trevo' },
      { char: '🌿', label: 'ervas' },
    ],
  },
  {
    title: 'Objetos e tecnologia',
    emojis: [
      { char: '📱', label: 'celular' },
      { char: '💻', label: 'notebook' },
      { char: '⌨️', label: 'teclado' },
      { char: '🖥️', label: 'computador' },
      { char: '📷', label: 'câmera' },
      { char: '🎧', label: 'fone de ouvido' },
      { char: '🎵', label: 'nota musical' },
      { char: '🎶', label: 'notas musicais' },
      { char: '📚', label: 'livros' },
      { char: '✏️', label: 'lápis' },
      { char: '🖊️', label: 'caneta' },
      { char: '🔑', label: 'chave' },
      { char: '🔒', label: 'cadeado' },
      { char: '🔓', label: 'cadeado aberto' },
      { char: '💡', label: 'lâmpada' },
      { char: '🧲', label: 'ímã' },
    ],
  },
  {
    title: 'Lugares e lazer',
    emojis: [
      { char: '🚗', label: 'carro' },
      { char: '🚕', label: 'táxi' },
      { char: '🚀', label: 'foguete' },
      { char: '✈️', label: 'avião' },
      { char: '🏠', label: 'casa' },
      { char: '🏢', label: 'prédio' },
      { char: '🏥', label: 'hospital' },
      { char: '🏪', label: 'loja de conveniência' },
      { char: '🏫', label: 'escola' },
      { char: '⛱️', label: 'guarda-sol' },
      { char: '🏖️', label: 'praia' },
      { char: '⚽', label: 'futebol' },
      { char: '🏀', label: 'basquete' },
      { char: '🎾', label: 'tênis' },
      { char: '🎮', label: 'videogame' },
      { char: '🎲', label: 'dado' },
      { char: '🎯', label: 'alvo' },
      { char: '🧘', label: 'meditação' },
    ],
  },
  {
    title: 'Clima e símbolos',
    emojis: [
      { char: '☀️', label: 'sol' },
      { char: '🌙', label: 'lua' },
      { char: '🌈', label: 'arco-íris' },
      { char: '☔', label: 'chuva' },
      { char: '❄️', label: 'floco de neve' },
      { char: '🌍', label: 'planeta terra' },
    ],
  },
];

/** Todos os emojis achatados (ordem da curadoria). */
export const ALL_EMOJIS: EmojiEntry[] = EMOJI_CATEGORIES.flatMap((category) => category.emojis);

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

/** Filtra por rótulo, insensível a acentos e caixa ("COMEMORACAO" acha
 * "comemoração"). Vazio = todos. */
export function filterEmojis(query: string): EmojiEntry[] {
  const needle = normalize(query.trim());
  if (!needle) return ALL_EMOJIS;
  return ALL_EMOJIS.filter((emoji) => normalize(emoji.label).includes(needle));
}

export type EmojiInsertion = { value: string; cursor: number };

/**
 * Insere o emoji entre start/end (seleção substituída) e devolve o novo
 * valor + posição do cursor logo após o emoji. Emojis contam como UMA
 * unidade mesmo com surrogate pairs — o cursor sai em posição válida.
 */
export function insertEmojiAt(
  text: string,
  emoji: string,
  start: number,
  end: number,
): EmojiInsertion {
  const clampedStart = Math.max(0, Math.min(start, text.length));
  const clampedEnd = Math.max(clampedStart, Math.min(end, text.length));
  const value = text.slice(0, clampedStart) + emoji + text.slice(clampedEnd);
  return { value, cursor: clampedStart + emoji.length };
}
