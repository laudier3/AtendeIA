import type { ReactNode } from 'react';

import { AgendaModuleHeader } from '@/components/painel/agenda/tabs';

/**
 * Módulo de agenda — cabeçalho comum com as 6 subabas (Visão geral,
 * Calendário, Disponibilidade, Profissionais, Agendamentos e
 * Configurações). A sessão é validada no layout do painel; cada página
 * busca os dados do tenant da sessão.
 */
export default function AgendaLayout({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-4">
      <AgendaModuleHeader />
      {children}
    </div>
  );
}
