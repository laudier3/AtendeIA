import type { Metadata } from 'next';
import Link from 'next/link';
import { BarChart3, HelpCircle, MessagesSquare, Plug, Settings, Users } from 'lucide-react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@smartatende/ui';
import { requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Ajuda' };

const FAQ = [
  {
    question: 'Como o painel calcula os números da visão geral?',
    answer:
      'Tudo é calculado no servidor a partir das conversas, mensagens, contatos e pagamentos da SUA empresa no banco de dados. Os comparativos usam os 30 dias atuais contra os 30 dias anteriores.',
  },
  {
    question: 'Por que não consigo responder mensagens pelo painel?',
    answer:
      'O envio de mensagens pelo painel será habilitado junto com a integração do WhatsApp. Enquanto isso, sua IA continua respondendo automaticamente quando o WhatsApp estiver conectado.',
  },
  {
    question: 'O que significa cada status de conversa?',
    answer:
      'Em andamento: a conversa está aberta. Não lido: o cliente enviou uma mensagem que ainda não foi lida. Resolvido: a conversa foi encerrada com sucesso.',
  },
  {
    question: 'Onde configuro o WhatsApp e a IA?',
    answer:
      'Na página Integrações você vê o estado real de cada conexão. As chaves são definidas no servidor (arquivo .env) — por segurança elas nunca aparecem no navegador.',
  },
  {
    question: 'Os dados de outros clientes da plataforma aparecem para mim?',
    answer:
      'Não. Cada empresa vê apenas os próprios dados — o isolamento é aplicado no servidor em toda consulta, não apenas na interface.',
  },
  {
    question: 'Como meus clientes agendam sem falar comigo?',
    answer:
      'Na aba Agenda > Visão geral fica o seu link público (smartatende.com/agendar/suaempresa) com QR Code. O cliente escolhe serviço, profissional, dia e horário e confirma pelo celular. Quando não há horário, a página explica o motivo exato (grade, bloqueio, antecedência).',
  },
  {
    question: 'Como funciona a loja pública?',
    answer:
      'Produtos cadastrados no catálogo (aba Agenda > Serviços) com foto, preço, estoque e variações aparecem em smartatende.com/loja/suaempresa. O cliente toca em "Pedir pelo WhatsApp" e o pedido nasce na conversa — carrinho e Pix chegam com o gateway de pagamento.',
  },
  {
    question: 'Como configuro lembretes de agendamento?',
    answer:
      'Em Agenda > Configurações, seção "Lembretes pelo WhatsApp": escolha até dois avisos (ex.: na véspera e 2h antes). Eles saem pelo número conectado para agendamentos confirmados — desligados por padrão.',
  },
  {
    question: 'O que o meu plano inclui e o que é cobrado à parte?',
    answer:
      'O plano define cotas (usuários, profissionais, mensagens/mês, números e campanhas) e libera IA, agenda com link público, CRM, catálogo e loja. O custo das mensagens do WhatsApp é cobrado pela Meta por conversa iniciada, à parte. O teste grátis dura 7 dias: cartão cadastrado sem cobrança imediata, mensalidade só após o teste.',
  },
] as const;

const SECTIONS = [
  { href: '/painel', label: 'Visão geral', icon: BarChart3 },
  { href: '/painel/conversas', label: 'Conversas', icon: MessagesSquare },
  { href: '/painel/leads', label: 'Leads', icon: Users },
  { href: '/painel/integracoes', label: 'Integrações', icon: Plug },
  { href: '/painel/configuracoes', label: 'Configurações', icon: Settings },
] as const;

/**
 * Ajuda (Fase 4): perguntas frequentes reais sobre o produto e atalhos
 * para as seções do painel.
 */
export default async function AjudaPage() {
  const user = await requireTenantSession();

  return (
    <div className="space-y-6">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Ajuda</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Respostas para as dúvidas mais comuns da {user.tenant.name}.
        </p>
      </section>

      <section aria-label="Seções do painel" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {SECTIONS.map((section) => (
          <Link
            key={section.href}
            href={section.href}
            className="flex items-center gap-3 rounded-xl border border-border/60 bg-card/60 px-4 py-3 text-sm font-medium outline-none transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <section.icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
            {section.label}
          </Link>
        ))}
      </section>

      <section aria-label="Perguntas frequentes" className="grid gap-4 lg:grid-cols-2">
        {FAQ.map((item) => (
          <Card key={item.question} className="border-border/60 bg-card/60">
            <CardHeader>
              <span className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
                <HelpCircle className="size-4" aria-hidden="true" />
              </span>
              <CardTitle className="text-base">{item.question}</CardTitle>
            </CardHeader>
            <CardContent>
              <CardDescription className="text-sm">{item.answer}</CardDescription>
            </CardContent>
          </Card>
        ))}
      </section>

      <p className="text-xs text-muted-foreground">
        Precisa de mais ajuda? Escreva para suporte@smartatende.com — respondemos em até 1 dia útil.
      </p>
    </div>
  );
}
