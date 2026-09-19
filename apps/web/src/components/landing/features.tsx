import type { LucideIcon } from 'lucide-react';
import {
  BarChart3,
  Brain,
  Building2,
  CalendarCheck,
  Clock,
  MessageCircle,
  Plug,
  ShieldCheck,
  Target,
  Users,
  Workflow,
} from 'lucide-react';
import { SectionHeading } from './section-heading';

const FEATURES: { icon: LucideIcon; title: string; description: string }[] = [
  {
    icon: Brain,
    title: 'Inteligência Artificial',
    description:
      'Respostas naturais, com a voz da sua marca, treinadas no contexto do seu negócio.',
  },
  {
    icon: MessageCircle,
    title: 'WhatsApp',
    description: 'Seus clientes já estão lá. A IA atende no canal que eles usam todos os dias.',
  },
  {
    icon: Clock,
    title: 'Atendimento 24/7',
    description:
      'Não perca clientes fora do horário: a IA responde de madrugada, no feriado e no fim de semana.',
  },
  {
    icon: Workflow,
    title: 'Automação',
    description: 'Agendamentos, confirmações e lembretes rodam sozinhos, direto na conversa.',
  },
  {
    icon: BarChart3,
    title: 'Relatórios',
    description: 'Métricas claras de conversas, resposta e conversão para guiar suas decisões.',
  },
  {
    icon: Plug,
    title: 'Integrações',
    description: 'Conecte sua agenda e suas ferramentas em um fluxo único, sem retrabalho.',
  },
  {
    icon: Users,
    title: 'CRM',
    description: 'Cada contato vira um cliente organizado, com o histórico completo da conversa.',
  },
  {
    icon: Target,
    title: 'Geração de leads',
    description:
      'A IA qualifica o interesse, captura o contato e entrega o lead pronto para a venda.',
  },
];

const TRUST = [
  { icon: ShieldCheck, label: 'LGPD desde o início' },
  { icon: Building2, label: 'Multiempresa com isolamento total' },
  { icon: CalendarCheck, label: 'Agenda integrada' },
] as const;

/** Grade de recursos com cards em vidro e faixa de confiança. */
export function Features() {
  return (
    <section id="recursos" className="scroll-mt-24">
      <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28">
        <SectionHeading
          badge="Recursos"
          title="Tudo o que seu atendimento precisa"
          description="Da primeira mensagem à venda fechada, sem trocar de número e sem instalar nada novo."
        />

        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((feature) => (
            <div
              key={feature.title}
              className="group/feature rounded-2xl border border-border/60 bg-card/60 p-6 backdrop-blur-xl transition-all duration-300 hover:-translate-y-1 hover:border-primary/40 hover:shadow-[0_20px_50px_-20px_var(--color-primary)]"
            >
              <span className="flex size-11 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20 transition-all duration-300 group-hover/feature:bg-primary group-hover/feature:text-primary-foreground group-hover/feature:shadow-[0_0_24px_-4px_var(--color-primary)]">
                <feature.icon className="size-5" aria-hidden="true" />
              </span>
              <h3 className="mt-4 font-semibold text-foreground">{feature.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                {feature.description}
              </p>
            </div>
          ))}
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-center gap-x-8 gap-y-3 text-sm text-muted-foreground">
          {TRUST.map((item) => (
            <span key={item.label} className="flex items-center gap-2">
              <item.icon className="size-4 text-primary" aria-hidden="true" />
              {item.label}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
