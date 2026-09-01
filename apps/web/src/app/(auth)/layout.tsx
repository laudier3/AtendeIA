import type { ReactNode } from 'react';
import { BackgroundFx } from '@/components/shared/background-fx';

/** Casca compartilhada de /entrar e /registrar: fundo + card centralizado. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-14">
      <BackgroundFx />
      {children}
    </main>
  );
}
