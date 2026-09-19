'use server';

import { cookies } from 'next/headers';
import { prisma } from '@smartatende/database';
import { updateThemeSchema } from '@smartatende/validation';

import { getCurrentUser } from '@/lib/auth';
import { THEME_COOKIE, themeCookieOptions } from '@/lib/theme-cookie';

/**
 * Troca de tema claro/escuro — desvios deliberados do padrão das demais
 * actions: sem auditLog (preferência de UI, não é dado de negócio) e sem
 * revalidatePath (mutar cookie já re-renderiza a página; revalidar `/`
 * tornaria rotas estáticas dinâmicas — o root layout NÃO lê cookies()).
 */
export type ThemeState = { message?: string };
const GENERIC_SAVE_ERROR = 'Não foi possível salvar. Tente novamente em instantes.';

export async function updateThemeAction(
  _prevState: ThemeState,
  formData: FormData,
): Promise<ThemeState> {
  const parsed = updateThemeSchema.safeParse({ theme: formData.get('theme') });
  if (!parsed.success) return { message: 'Tema inválido.' };

  const theme = parsed.data.theme;

  // httpOnly: false — o script anti-flash do <head> lê document.cookie.
  const cookieStore = await cookies();
  cookieStore.set(THEME_COOKIE, theme, themeCookieOptions());

  const user = await getCurrentUser();
  if (!user) return {}; // visitante deslogado: só o cookie.

  try {
    // Read-modify-write: preserva outras chaves de preferences.
    const current = await prisma.user.findUnique({
      where: { id: user.id },
      select: { preferences: true },
    });
    await prisma.user.update({
      where: { id: user.id },
      data: { preferences: { ...((current?.preferences as object) ?? {}), theme } },
    });
  } catch (error) {
    console.error('[tema] falha ao salvar preferência:', error);
    return { message: GENERIC_SAVE_ERROR };
  }
  return {};
}
