/**
 * Constantes/helpers do tema SEM imports pesados — client e server
 * importam daqui (o script anti-flash do <head> também usa o nome do
 * cookie, então mantê-lo aqui centraliza a fonte da verdade).
 */
export const THEME_COOKIE = 'smartatende_theme';
export const THEME_COOKIE_MAX_AGE = 365 * 24 * 60 * 60; // 1 ano

/// Padrão inicial CLARO desde out/2026: usuários sem cookie/preferência
/// salvos começam no claro; quem já escolheu mantém o cookie com o valor
/// salvo (o script anti-flash e o ThemeToggle leem o cookie real).
export const DEFAULT_THEME = 'light';
export type Theme = 'light' | 'dark';

export function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark';
}

/** Cookie NÃO-httpOnly: o script anti-flash lê document.cookie antes do paint. */
export function themeCookieOptions() {
  return {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: THEME_COOKIE_MAX_AGE,
  };
}

/** Lê o tema do cookie no CLIENT (document só existe no navegador). */
export function readThemeFromCookie(): Theme {
  const raw = document.cookie.match(/(?:^|; )smartatende_theme=([^;]*)/)?.[1];
  const value = raw !== undefined ? decodeURIComponent(raw) : null;
  return isTheme(value) ? value : DEFAULT_THEME;
}

/** Evento disparado quando a classe do <html> muda (toggle/ThemeSync). */
export const THEME_EVENT = 'smartatende:themechange';

/** Snapshot para useSyncExternalStore: a classe REAL do <html>. */
export function getThemeFromDom(): Theme {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

export function subscribeToTheme(callback: () => void): () => void {
  window.addEventListener(THEME_EVENT, callback);
  return () => window.removeEventListener(THEME_EVENT, callback);
}

export function dispatchThemeChange(): void {
  window.dispatchEvent(new Event(THEME_EVENT));
}
