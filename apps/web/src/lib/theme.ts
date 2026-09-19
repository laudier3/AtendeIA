import 'server-only';

import { cookies } from 'next/headers';
import { prisma } from '@smartatende/database';

import { THEME_COOKIE, isTheme, themeCookieOptions } from '@/lib/theme-cookie';

/**
 * Login: DB → cookie, SÓ se não houver cookie. Um visitante que trocou o
 * tema deslogado (só cookie) mantém a escolha local ao entrar; sem cookie,
 * a preferência salva no banco passa a valer em qualquer dispositivo.
 */
export async function syncThemeCookieOnLogin(userId: string): Promise<void> {
  const cookieStore = await cookies();
  if (cookieStore.has(THEME_COOKIE)) return;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { preferences: true },
  });
  const theme = (user?.preferences as { theme?: unknown } | null)?.theme;
  if (isTheme(theme)) cookieStore.set(THEME_COOKIE, theme, themeCookieOptions());
}
