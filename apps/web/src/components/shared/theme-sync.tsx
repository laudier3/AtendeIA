'use client';

import { useLayoutEffect } from 'react';

import { dispatchThemeChange, readThemeFromCookie } from '@/lib/theme-cookie';

/**
 * Reaplica o tema do cookie após a hidratação, em TODAS as páginas.
 * Necessário porque em dev o Strict Mode remonta o <html> e apaga a classe
 * que o script inline do <head> setou (doc "preventing flash before
 * hydration"). Também mantém a meta theme-color coerente com o tema.
 */
export function ThemeSync() {
  useLayoutEffect(() => {
    const isDark = readThemeFromCookie() !== 'light';
    document.documentElement.classList.toggle('dark', isDark);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', isDark ? '#060a14' : '#f4f4f1'); // branco fosco do --background claro
    dispatchThemeChange(); // mantém o ícone do ThemeToggle coerente
  }, []);
  return null;
}
