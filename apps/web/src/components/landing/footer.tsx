import Link from 'next/link';
import { MessageCircle, ShieldCheck } from 'lucide-react';

const COLUMNS = [
  {
    title: 'Produto',
    links: [
      { href: '#recursos', label: 'Recursos' },
      { href: '#demonstracao', label: 'Demonstração' },
      { href: '#como-funciona', label: 'Como funciona' },
      { href: '#planos', label: 'Planos e preços' },
    ],
  },
  {
    title: 'Para o seu negócio',
    links: [
      { href: '/para/clinicas', label: 'Clínicas e estética' },
      { href: '/para/saloes', label: 'Salões e barbearias' },
      { href: '/para/pet-shops', label: 'Pet shops' },
      { href: '/para/lojas', label: 'Lojas e e-commerce' },
    ],
  },
  {
    title: 'Contato',
    links: [
      { href: '/registrar', label: 'Começar agora' },
      { href: '/termos', label: 'Termos de uso' },
      { href: '/privacidade', label: 'Privacidade' },
      { href: '/api/ready', label: 'Status da API' },
    ],
  },
] as const;

/** Rodapé minimalista com navegação e notas legais. */
export function Footer() {
  return (
    <footer className="border-t border-border/60">
      <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6">
        <div className="grid gap-10 md:grid-cols-[1.6fr_1fr_1fr_1fr]">
          {/* Marca */}
          <div>
            <Link href="/" className="flex items-center gap-2.5" aria-label="smartatende — início">
              <span className="flex size-9 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-md shadow-primary/30">
                <MessageCircle className="size-5" aria-hidden="true" />
              </span>
              <span className="text-lg font-semibold tracking-tight">smartatende</span>
            </Link>
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-muted-foreground">
              Atendimento automatizado por IA no WhatsApp para clínicas, consultórios e salões que
              vivem de agenda.
            </p>
            <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 text-primary" aria-hidden="true" />
              LGPD desde o início
            </p>
          </div>

          {/* Colunas de links */}
          {COLUMNS.map((column) => (
            <nav key={column.title} aria-label={column.title}>
              <h3 className="text-sm font-semibold text-foreground">{column.title}</h3>
              <ul className="mt-4 space-y-2.5">
                {column.links.map((link) => (
                  <li key={link.label}>
                    <a
                      href={link.href}
                      className="text-sm text-muted-foreground transition-colors hover:text-primary"
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <div className="mt-12 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-6 text-xs text-muted-foreground">
          <p>© 2026 smartatende — Atendimento IA no WhatsApp.</p>
          <p>Feito para clínicas, consultórios, salões e pequenas empresas.</p>
        </div>
      </div>
    </footer>
  );
}
