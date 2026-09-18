import type { ReactNode } from 'react';
import { Header } from '@/components/landing/header';
import { Footer } from '@/components/landing/footer';

/** Estrutura comum das páginas legais (Termos, Privacidade). */
export function LegalShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <Header />
      <main className="flex-1">
        <section className="mx-auto max-w-3xl px-4 py-16 sm:px-6 sm:py-24">
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
          <div className="mt-6 space-y-4 text-pretty leading-relaxed text-muted-foreground">
            {children}
          </div>
          <p className="mt-10 text-xs text-muted-foreground">
            Última atualização: 17 de setembro de 2026.
          </p>
        </section>
      </main>
      <Footer />
    </div>
  );
}
