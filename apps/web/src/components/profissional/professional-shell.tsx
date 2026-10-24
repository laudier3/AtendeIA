'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CalendarDays, CalendarRange, LogOut, MessageCircle } from 'lucide-react';

import { cn } from '@smartatende/ui';
import { logoutAction } from '@/app/actions/auth';

const NAV = [
  { href: '/profissional', label: 'Hoje', icon: CalendarDays, exact: true },
  { href: '/profissional/calendario', label: 'Calendário', icon: CalendarRange, exact: false },
] as const;

/**
 * Casca da área do profissional: topo com empresa/profissional, navegação
 * mínima (Hoje + Calendário) e sair. Sem sidebar do painel — o papel
 * PROFISSIONAL nunca vê itens da gestão.
 */
export function ProfessionalShell({
  userName,
  tenantName,
  professionalName,
  children,
}: {
  userName: string;
  tenantName: string;
  professionalName: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  return (
    <div className="min-h-svh bg-background">
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-3 px-4">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <MessageCircle className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold tracking-tight">{tenantName}</p>
            <p className="truncate text-xs text-muted-foreground">
              {professionalName} · {userName}
            </p>
          </div>
          <nav aria-label="Área do profissional" className="flex items-center gap-1.5">
            {NAV.map((item) => {
              const active = item.exact
                ? pathname === item.href
                : pathname === item.href || pathname.startsWith(`${item.href}/`);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors',
                    active
                      ? 'border-primary/50 bg-primary/10 text-foreground'
                      : 'border-border bg-background/40 text-muted-foreground hover:border-primary/30 hover:text-foreground',
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                  <span className="hidden sm:inline">{item.label}</span>
                </Link>
              );
            })}
            <form action={logoutAction}>
              <button
                type="submit"
                title="Sair"
                aria-label="Sair"
                className="inline-flex size-8 items-center justify-center rounded-full border border-border bg-background/40 text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
              >
                <LogOut className="size-4" aria-hidden="true" />
              </button>
            </form>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
