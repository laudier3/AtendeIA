/**
 * Regra pura de quando tocar o som de notificação. Separada do Web Audio
 * de propósito: a decisão é testável por unit em node, o áudio não é.
 */

/**
 * Toca apenas quando a contagem AUMENTA. `prevCount < 0` representa o
 * estado inicial desconhecido — nunca toca na montagem.
 */
export function shouldPlayNotificationSound(prevCount: number, nextCount: number): boolean {
  return nextCount > prevCount && prevCount >= 0;
}
