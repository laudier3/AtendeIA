/**
 * Store do `prefers-reduced-motion` para useSyncExternalStore — padrão
 * igual ao tema (theme-cookie): snapshot do SERVIDOR fixo (false) e, após
 * montar, o valor real do media query. Usado pelo contador de conexões
 * (anima só quando o usuário não pediu menos movimento).
 */
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

export function getReducedMotion(): boolean {
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

export function subscribeReducedMotion(callback: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}
