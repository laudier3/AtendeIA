import type { ReactNode } from 'react';
import { MessageCircle } from 'lucide-react';

/**
 * Card de vidro padrão das páginas de autenticação: logo, título,
 * conteúdo e link de rodapé (entrar ↔ registrar).
 */
export function AuthCard({
  title,
  description,
  footer,
  children,
}: {
  title: string;
  description: string;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="relative w-full max-w-md">
      {/* Brilho verde atrás do card */}
      <div
        aria-hidden="true"
        className="absolute -inset-x-8 -top-8 h-40 animate-glow-pulse rounded-full bg-primary/15 blur-[90px]"
      />

      <div className="relative rounded-2xl border border-border/60 bg-card/70 p-8 shadow-2xl shadow-black/50 backdrop-blur-xl sm:p-10">
        <div className="flex flex-col items-center gap-2 text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/30">
            <MessageCircle className="size-6" aria-hidden="true" />
          </span>
          <h1 className="mt-2 text-2xl font-bold tracking-tight">{title}</h1>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>

        <div className="mt-8">{children}</div>
      </div>

      <p className="mt-6 text-center text-sm text-muted-foreground">{footer}</p>
    </div>
  );
}
