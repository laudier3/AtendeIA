'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  CalendarDays,
  CalendarRange,
  Clock3,
  LayoutDashboard,
  ListChecks,
  Settings2,
  Store,
  UserRound,
} from 'lucide-react';

/**
 * Navegação do módulo de agenda — 6 subabas. Item ativo por pathname
 * (começa com o href + fronteira de segmento; a raiz casa exata).
 */
const TABS = [
  { href: '/painel/agenda', label: 'Visão geral', icon: LayoutDashboard },
  { href: '/painel/agenda/calendario', label: 'Calendário', icon: CalendarDays },
  { href: '/painel/agenda/disponibilidade', label: 'Disponibilidade', icon: Clock3 },
  { href: '/painel/agenda/profissionais', label: 'Profissionais', icon: UserRound },
  { href: '/painel/agenda/servicos', label: 'Serviços', icon: Store },
  { href: '/painel/agenda/agendamentos', label: 'Agendamentos', icon: ListChecks },
  { href: '/painel/agenda/configuracoes', label: 'Configurações', icon: Settings2 },
] as const;

export function AgendaTabs() {
  const pathname = usePathname();

  const isActive = (href: string) =>
    href === '/painel/agenda' ? pathname === href : pathname.startsWith(href);

  return (
    <nav aria-label="Seções da agenda" className="flex flex-wrap gap-1.5">
      {TABS.map((tab) => {
        const active = isActive(tab.href);
        const Icon = tab.icon;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
              active
                ? 'border-primary/50 bg-primary/10 text-foreground'
                : 'border-border bg-background/40 text-muted-foreground hover:border-primary/30 hover:text-foreground'
            }`}
          >
            <Icon className="size-4" aria-hidden="true" />
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function AgendaModuleHeader() {
  return (
    <section aria-label="Título">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
          <CalendarRange className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Agenda</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Agenda única para o painel e a IA: horários, profissionais e agendamentos em tempo real,
            no fuso de Brasília.
          </p>
        </div>
      </div>
      <div className="mt-4">
        <AgendaTabs />
      </div>
    </section>
  );
}
