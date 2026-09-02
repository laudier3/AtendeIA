import Link from 'next/link';
import { Button } from '@atendeia/ui';
import { ArrowRight, MessageCircle } from 'lucide-react';

import { getCurrentUser } from '@/lib/auth';
import { initialsOf } from '@/components/painel/labels';

const NAV = [
  { href: '#recursos', label: 'Recursos' },
  { href: '#demonstracao', label: 'Demonstração' },
  { href: '#como-funciona', label: 'Como funciona' },
  { href: '#planos', label: 'Planos' },
] as const;

/**
 * Cabeçalho fixo com glassmorphism. Quando há sessão válida (validada no
 * banco via cookie), o link "Entrar" dá lugar ao avatar do usuário e o
 * CTA vira "Abrir painel" — a home fica estática para visitantes e
 * personalizada para clientes logados.
 */
export async function Header() {
  const user = await getCurrentUser();
  return (
    <header className="sticky top-0 z-50 border-b border-white/5 bg-background/70 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5" aria-label="AtendeIA — início">
          <span className="flex size-9 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-md shadow-primary/30">
            <MessageCircle className="size-5" aria-hidden="true" />
          </span>
          <span className="text-lg font-semibold tracking-tight">
            Atende<span className="text-primary">IA</span>
          </span>
        </Link>
        <nav className="hidden items-center gap-1 md:flex" aria-label="Principal">
          {NAV.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
            >
              {item.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          {user ? (
            <Link
              href="/painel"
              aria-label={`Abrir seu painel (${user.name})`}
              title={`Painel de ${user.name}`}
              className="flex size-9 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary ring-1 ring-primary/30 transition-colors hover:bg-primary/25 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {initialsOf(user.name)}
            </Link>
          ) : (
            <Link
              href="/entrar"
              className="rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground"
            >
              Entrar
            </Link>
          )}
          {user ? (
            <Button size="sm" render={<a href="/painel" />}>
              Abrir painel
              <ArrowRight data-icon="inline-end" aria-hidden="true" />
            </Button>
          ) : (
            <Button size="sm" render={<a href="/registrar" />}>
              Começar agora
              <ArrowRight data-icon="inline-end" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}
