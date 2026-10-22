'use client';

import { useActionState, useSyncExternalStore } from 'react';
import { Moon, Sun } from 'lucide-react';
import { Button } from '@smartatende/ui';

import { updateThemeAction } from '@/app/actions/theme';
import {
  DEFAULT_THEME,
  dispatchThemeChange,
  getThemeFromDom,
  subscribeToTheme,
  type Theme,
} from '@/lib/theme-cookie';

/**
 * Toggle claro/escuro. O tema vem de useSyncExternalStore com snapshot de
 * SERVIDOR fixo (light — o padrão inicial) — o mesmo padrão do
 * CookieConsent: a hidratação usa o snapshot do servidor (nunca diverge do
 * SSR) e, após montar, o store lê a classe real do <html> aplicada pelo
 * script anti-flash do <head>.
 */
export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribeToTheme, getThemeFromDom, () => DEFAULT_THEME);
  const [, formAction, isPending] = useActionState(updateThemeAction, {});

  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  const nextLabel = next === 'dark' ? 'Mudar para tema escuro' : 'Mudar para tema claro';

  function toggle() {
    document.documentElement.classList.toggle('dark', next === 'dark'); // otimista
    dispatchThemeChange(); // re-renderiza os toggles na página
    const formData = new FormData();
    formData.set('theme', next);
    // Sem <form>+hidden input de propósito: o valor "próximo" é montado
    // aqui no handler — determinístico mesmo sob batching do React.
    void formAction(formData);
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-lg"
      aria-label={nextLabel}
      title={nextLabel}
      aria-busy={isPending}
      onClick={toggle}
    >
      {next === 'dark' ? (
        <Moon className="size-5" aria-hidden="true" />
      ) : (
        <Sun className="size-5" aria-hidden="true" />
      )}
    </Button>
  );
}
