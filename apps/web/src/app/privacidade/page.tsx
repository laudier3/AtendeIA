import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { LegalShell } from '@/components/legal/legal-shell';

export const metadata: Metadata = {
  title: 'Política de privacidade — smartatende',
  description:
    'Política de privacidade da smartatende: quais dados coletamos, como tratamos, com quem compartilhamos e como você exerce seus direitos previstos na LGPD.',
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
      <div className="mt-2 space-y-3">{children}</div>
    </section>
  );
}

function List({ items }: { items: ReactNode[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-6">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

export default function PrivacidadePage() {
  return (
    <LegalShell title="Política de privacidade">
      <p>
        Esta Política de privacidade descreve como a <strong>smartatende</strong> (smartatende.com)
        coleta, usa, armazena, compartilha e protege dados pessoais, em conformidade com a Lei Geral
        de Proteção de Dados — LGPD (Lei nº 13.709/2018) e o Marco Civil da Internet (Lei nº
        12.965/2014).
      </p>
      <p>
        Ao usar o site, criar uma conta ou assinar a plataforma, você declara ter lido esta
        Política. Se não concordar com ela, não utilize os serviços.
      </p>

      <Section title="1. Quem trata os seus dados (agentes de tratamento)">
        <p>
          A smartatende é a <strong>controladora</strong> dos dados pessoais que você nos fornece no
          cadastro, no uso do site e na contratação dos serviços. Nas conversas conduzidas em nome
          da sua empresa, <strong>você é o controlador</strong> dos dados dos seus clientes e a
          smartatende atua como <strong>operadora</strong>, tratando esses dados somente para
          executar o serviço contratado, conforme suas instruções e esta Política.
        </p>
        <p>
          Para exercer direitos, correções ou dúvidas sobre privacidade, escreva para{' '}
          <a
            href="mailto:suporte@smartatende.com"
            className="underline decoration-primary/60 underline-offset-2"
          >
            suporte@smartatende.com
          </a>
          .
        </p>
      </Section>

      <Section title="2. Dados que coletamos">
        <p>
          <strong>Dados fornecidos por você:</strong> nome, e-mail, telefone, senha (armazenada
          apenas em forma de hash), nome e dados da sua empresa, número do WhatsApp conectado, chave
          PIX de afiliado (quando aplicável) e mensagens que você envia ao suporte.
        </p>
        <p>
          <strong>Dados coletados automaticamente:</strong> registros de acesso (endereço IP, data,
          hora, páginas visitadas, navegador e sistema operacional), identificadores de sessão e
          cookies, conforme a seção 6.
        </p>
        <p>
          <strong>Dados das conversas dos seus clientes:</strong> conteúdo das mensagens de
          WhatsApp, identificadores dos contatos e histórico de conversas, tratados em seu nome para
          operar a assistente de IA, gerar relatórios e permitir o atendimento humano.
        </p>
        <p>
          <strong>Dados de pagamento:</strong> processados diretamente pelo nosso provedor (Stripe).
          Não armazenamos números completos de cartão — recebemos apenas identificadores de
          transação e status de cobrança.
        </p>
      </Section>

      <Section title="3. Finalidades e bases legais">
        <List
          items={[
            <>
              <strong>Execução do contrato</strong> (art. 7º, V, LGPD): criar e administrar sua
              conta, processar assinaturas, operar a assistente de IA, enviar faturas e prestar
              suporte.
            </>,
            <>
              <strong>Consentimento</strong> (art. 7º, I, LGPD): cookies não essenciais e envio de
              comunicações de marketing, quando você optar por recebê-las — revogável a qualquer
              momento.
            </>,
            <>
              <strong>Obrigação legal ou regulatória</strong> (art. 7º, II, LGPD): guarda de
              registros fiscais, atendimento a ordens judiciais e requisições de autoridades.
            </>,
            <>
              <strong>Legítimo interesse</strong> (art. 7º, IX, LGPD): prevenção a fraudes,
              segurança da informação, métricas agregadas de uso e melhoria do produto — sempre
              respeitados os seus direitos e liberdades fundamentais.
            </>,
          ]}
        />
      </Section>

      <Section title="4. Compartilhamento de dados">
        <p>
          Não vendemos dados pessoais. Compartilhamos dados apenas com operadores e parceiros
          essenciais ao serviço, mediante contratos que exigem confidencialidade e uso limitado à
          finalidade contratada:
        </p>
        <List
          items={[
            <>
              <strong>Meta (WhatsApp Cloud API):</strong> transmissão e recebimento das mensagens
              que a assistente processa;
            </>,
            <>
              <strong>Provedor de IA (DeepSeek ou OpenAI, conforme configuração):</strong> geração
              das respostas automáticas. As conversas não são usadas para treinar modelos de outros
              clientes;
            </>,
            <>
              <strong>Stripe:</strong> processamento de pagamentos e assinaturas;
            </>,
            <>
              <strong>Resend:</strong> envio de e-mails transacionais (boas-vindas, verificação,
              recuperação de senha, avisos de pagamento) e campanhas de marketing com opt-out;
            </>,
            <>
              <strong>Infraestrutura (hospedagem, banco de dados, filas):</strong> armazenamento e
              processamento técnico dos dados.
            </>,
          ]}
        />
        <p>
          Também compartilhamos dados quando exigido por lei, ordem judicial ou autoridade
          competente, sempre nos limites estritos da requisição.
        </p>
      </Section>

      <Section title="5. Transferência internacional">
        <p>
          Alguns operadores podem processar dados fora do Brasil (por exemplo, Meta, Stripe, Resend
          e provedores de IA). Nesses casos, buscamos garantir que o tratamento ocorra com
          salvaguardas adequadas e em conformidade com a LGPD, nos termos dos arts. 33 a 36.
        </p>
      </Section>

      <Section title="6. Cookies e tecnologias semelhantes">
        <p>Cookies são pequenos arquivos armazenados no seu navegador. Usamos:</p>
        <List
          items={[
            <>
              <strong>Cookies essenciais:</strong> sessão de autenticação, atribuição de indicação
              de afiliado e o registro da sua escolha no aviso de cookies. Sem eles, a plataforma
              não funciona adequadamente e não dependem de consentimento;
            </>,
            <>
              <strong>Cookies de experiência (opcionais):</strong> preferências de uso que melhoram
              a sua navegação, ativados somente com o seu consentimento no aviso exibido na primeira
              visita.
            </>,
          ]}
        />
        <p>
          No aviso de cookies, você pode escolher <strong>Aceitar todos</strong> ou{' '}
          <strong>Somente necessários</strong>. A escolha fica registrada por 1 (um) ano e pode ser
          alterada a qualquer momento apagando os dados de navegação deste site no seu navegador.
          Não usamos cookies de publicidade de terceiros.
        </p>
      </Section>

      <Section title="7. Seus direitos (art. 18 da LGPD)">
        <p>Você pode solicitar, a qualquer momento e gratuitamente:</p>
        <List
          items={[
            'confirmação da existência de tratamento e acesso aos seus dados;',
            'correção de dados incompletos, inexatos ou desatualizados;',
            'anonimização, bloqueio ou eliminação de dados desnecessários, excessivos ou tratados em desconformidade com a LGPD;',
            'portabilidade dos seus dados a outro fornecedor de serviço;',
            'eliminação dos dados tratados com base no consentimento, quando aplicável;',
            'informação sobre com quem compartilhamos dados;',
            'revogação do consentimento, a qualquer momento, e informação sobre as consequências;',
            'revisão de decisões automatizadas relevantes que afetem seus interesses.',
          ]}
        />
        <p>
          Para exercer seus direitos, escreva para{' '}
          <a
            href="mailto:suporte@smartatende.com"
            className="underline decoration-primary/60 underline-offset-2"
          >
            suporte@smartatende.com
          </a>{' '}
          — respondemos em até 15 (quinze) dias. Antes de atender, podemos pedir informações para
          confirmar sua identidade, evitando o vazamento de dados a terceiros.
        </p>
      </Section>

      <Section title="8. Retenção e eliminação">
        <List
          items={[
            'Dados da conta e conversas: mantidos enquanto a conta estiver ativa e, após o encerramento, pelo prazo necessário para cumprir obrigações legais, fiscais ou exercer direitos em processos;',
            'Registros de acesso: mantidos por até 6 (seis) meses, conforme o Marco Civil da Internet;',
            'Dados tratados com base em consentimento: eliminados após a revogação, salvo obrigação legal de guarda;',
            'Ao final dos prazos, os dados são eliminados ou anonimizados de forma segura.',
          ]}
        />
      </Section>

      <Section title="9. Segurança">
        <p>
          Adotamos medidas técnicas e organizacionais adequadas, incluindo: criptografia em trânsito
          (TLS) e em repouso para dados sensíveis; segredos de integração (token do WhatsApp, chave
          PIX) cifrados com AES-256-GCM; senhas armazenadas apenas em forma de hash; isolamento
          lógico de dados entre contas; controle de acesso por papel; e trilhas de auditoria de
          eventos sensíveis.
        </p>
        <p>
          Nenhum sistema é infalível. Em caso de incidente de segurança com risco relevante aos
          titulares, comunicaremos você e, quando aplicável, a Autoridade Nacional de Proteção de
          Dados (ANPD), nos termos do art. 48 da LGPD.
        </p>
      </Section>

      <Section title="10. Privacidade de crianças e adolescentes">
        <p>
          A plataforma é destinada a maiores de 18 anos ou a menores representados. Não coletamos
          intencionalmente dados de crianças ou adolescentes sem o consentimento dos responsáveis
          legais, na forma do art. 14 da LGPD.
        </p>
      </Section>

      <Section title="11. Alterações desta Política">
        <p>
          Podemos atualizar esta Política a qualquer momento. Alterações relevantes são comunicadas
          por e-mail e/ou aviso no painel com antecedência razoável. A data de atualização no final
          desta página indica a versão vigente.
        </p>
      </Section>

      <Section title="12. Contato">
        <p>
          Dúvidas, pedidos de titulares ou relatos de incidentes podem ser enviados para{' '}
          <a
            href="mailto:suporte@smartatende.com"
            className="underline decoration-primary/60 underline-offset-2"
          >
            suporte@smartatende.com
          </a>
          .
        </p>
      </Section>
    </LegalShell>
  );
}
