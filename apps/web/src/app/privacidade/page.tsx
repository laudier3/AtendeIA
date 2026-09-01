import type { Metadata } from 'next';
import { LegalShell } from '@/components/legal/legal-shell';

export const metadata: Metadata = {
  title: 'Privacidade — AtendeIA',
  description: 'Política de privacidade da plataforma AtendeIA, atendimento por IA no WhatsApp.',
};

export default function PrivacidadePage() {
  return (
    <LegalShell title="Privacidade">
      <p>
        A AtendeIA nasce com <strong>LGPD desde o início</strong>: consentimento, opt-out e trilhas
        de auditoria fazem parte da fundação da plataforma, e os dados dos clientes nunca treinam
        modelos de outros clientes.
      </p>
      <p>
        Nesta Fase 1, o site <strong>não coleta dados pessoais</strong> e não utiliza cookies de
        rastreamento.
      </p>
      <p>
        A política de privacidade completa, cobrindo o tratamento de dados nas conversas de
        WhatsApp, será publicada junto com o lançamento do cadastro, na Fase 2.
      </p>
    </LegalShell>
  );
}
