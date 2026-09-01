import type { Metadata } from 'next';
import { LegalShell } from '@/components/legal/legal-shell';

export const metadata: Metadata = {
  title: 'Termos de uso — AtendeIA',
  description: 'Termos de uso da plataforma AtendeIA, atendimento por IA no WhatsApp.',
};

export default function TermosPage() {
  return (
    <LegalShell title="Termos de uso">
      <p>
        A AtendeIA está em <strong>Fase 1 — fundação do produto</strong>: esta versão apresenta a
        plataforma e seus planos, mas ainda não há cadastro, assinatura nem cobrança.
      </p>
      <p>
        Nesta fase, a navegação no site é livre e nenhum dado pessoal é coletado, armazenado ou
        compartilhado.
      </p>
      <p>
        Os termos completos de uso, incluindo condições de assinatura, pagamento, cancelamento e
        responsabilidades, serão publicados junto com o lançamento do cadastro, na Fase 2.
      </p>
    </LegalShell>
  );
}
