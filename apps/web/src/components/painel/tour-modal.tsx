'use client';

import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { cn } from '@smartatende/ui';
import {
  BarChart3,
  CalendarDays,
  LayoutDashboard,
  Megaphone,
  MessagesSquare,
  Plug,
  Rocket,
  Settings,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';

const TOUR_STORAGE_KEY = 'smartatende.tour.done';

/**
 * Tour de boas-vindas do painel (onboarding): apresenta as áreas reais do
 * sistema — nada de funcionalidade inventada, cada etapa descreve uma rota
 * que existe (/painel/*). Abre UMA vez por navegador na primeira visita ao
 * painel; qualquer fechamento (Pular tour, Concluir, Esc ou backdrop)
 * grava o dismiss em localStorage (mesma família de chaves
 * `smartatende.*` da sidebar) e o tour não volta. Montado dentro do
 * PainelShell — acima do modal de planos (z-[60] > z-50), então o
 * onboarding passa na frente do lembrete de assinatura no primeiro login.
 */

type TourStep = {
  title: string;
  description: string;
  icon: LucideIcon;
  /** Mesma linha de cores dos ícones da sidebar — identidade visual. */
  iconColor: string;
};

const TOUR_STEPS: TourStep[] = [
  {
    title: 'Bem-vindo(a) ao painel',
    description:
      'Aqui você acompanha o atendimento automatizado por IA no WhatsApp da sua empresa. Este rápido tour mostra o que cada área faz.',
    icon: LayoutDashboard,
    iconColor: 'text-sky-600 dark:text-sky-400',
  },
  {
    title: 'Visão geral',
    description:
      'O resumo do atendimento: conversas, leads, vendas e receita, com gráfico por período. Os planos disponíveis ficam nesta página também.',
    icon: LayoutDashboard,
    iconColor: 'text-sky-600 dark:text-sky-400',
  },
  {
    title: 'Conversas',
    description:
      'Acompanhe em tempo real as conversas dos clientes com a IA e assuma o atendimento quando quiser — a conversa continua no mesmo número.',
    icon: MessagesSquare,
    iconColor: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    title: 'Agenda',
    description:
      'A IA agenda compromissos durante as conversas. Aqui você vê a grade semanal e gerencia os agendamentos — o sino avisa quando chega um novo.',
    icon: CalendarDays,
    iconColor: 'text-violet-600 dark:text-violet-400',
  },
  {
    title: 'Leads',
    description:
      'Clientes capturados nas conversas viram leads com nome e contato. Acompanhe o histórico de cada um e exporte a lista quando precisar.',
    icon: Users,
    iconColor: 'text-amber-600 dark:text-amber-400',
  },
  {
    title: 'Campanhas',
    description:
      'Envie campanhas de WhatsApp para a sua base: ofertas, novidades e agendamento — com o envio respeitando a janela permitida.',
    icon: Megaphone,
    iconColor: 'text-rose-600 dark:text-rose-400',
  },
  {
    title: 'Relatórios',
    description:
      'Veja o volume de conversas por semana e seus contatos mais ativos para acompanhar o desempenho do atendimento.',
    icon: BarChart3,
    iconColor: 'text-cyan-600 dark:text-cyan-400',
  },
  {
    title: 'IA de atendimento',
    description:
      'Configure como a IA atende: instruções, tom de voz e o treinamento com os dados da sua empresa.',
    icon: Sparkles,
    iconColor: 'text-fuchsia-600 dark:text-fuchsia-400',
  },
  {
    title: 'Integrações',
    description:
      'Conecte o WhatsApp Business API para a IA começar a atender — com passo a passo em vídeo para facilitar a configuração.',
    icon: Plug,
    iconColor: 'text-indigo-600 dark:text-indigo-400',
  },
  {
    title: 'Configurações',
    description: 'Gerencie seu perfil, os dados da empresa, a equipe e a assinatura do plano.',
    icon: Settings,
    iconColor: 'text-teal-600 dark:text-teal-400',
  },
  {
    title: 'Tudo pronto!',
    description:
      'Explore à vontade — a IA já cuida do atendimento enquanto você acompanha tudo por aqui. Qualquer dúvida, a página Ajuda está no menu do usuário.',
    icon: Rocket,
    iconColor: 'text-primary',
  },
];

export function TourModal() {
  const [mounted, setMounted] = useState(false);
  const [step, setStep] = useState(0);
  const doneRef = useRef(false);

  // Só abre após a hidratação: o estado de "já viu" vem do localStorage
  // (lido no CLIENTE) — nunca diverge do HTML do servidor, que não
  // renderiza o dialog.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      try {
        if (window.localStorage.getItem(TOUR_STORAGE_KEY) === '1') return;
      } catch {
        // Armazenamento indisponível (modo anônimo): mostra nesta sessão.
      }
      setMounted(true);
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  function markDone(): void {
    if (doneRef.current) return;
    doneRef.current = true;
    try {
      window.localStorage.setItem(TOUR_STORAGE_KEY, '1');
    } catch {
      // Sem persistência possível: o tour volta na próxima visita.
    }
  }

  if (!mounted) return null;

  // `step` é sempre clampado dentro de TOUR_STEPS, mas o index fica
  // possivelmente undefined sob noUncheckedIndexedAccess — guard honesto.
  const current = TOUR_STEPS[step];
  if (!current) return null;
  const lastIndex = TOUR_STEPS.length - 1;
  const isLast = step === lastIndex;
  const Icon = current.icon;

  return (
    <Dialog.Root defaultOpen onOpenChange={(open) => !open && markDone()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[60] bg-black/70 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-[60] max-h-[85dvh] w-[min(92vw,26rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/70 bg-background p-5 shadow-2xl outline-none sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <span
              aria-hidden="true"
              className={cn(
                'flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 ring-1 ring-primary/20',
                current.iconColor,
              )}
            >
              <Icon className="size-5" />
            </span>
            <Dialog.Close
              className={cn(
                'inline-flex h-8 shrink-0 items-center justify-center rounded-lg px-2.5 text-sm font-medium text-muted-foreground transition-colors outline-none',
                'hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
              )}
            >
              Pular tour
            </Dialog.Close>
          </div>

          <Dialog.Title className="mt-4 text-lg font-bold tracking-tight">
            {current.title}
          </Dialog.Title>
          <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            {current.description}
          </Dialog.Description>

          {/* Progresso: etapa X de N + bolinhas por passo. */}
          <div className="mt-5 flex items-center gap-3">
            <p className="text-xs font-medium text-muted-foreground" aria-live="polite">
              Etapa {step + 1} de {TOUR_STEPS.length}
            </p>
            <div className="flex flex-1 items-center justify-end gap-1.5" aria-hidden="true">
              {TOUR_STEPS.map((tourStep, index) => (
                <span
                  key={tourStep.title}
                  className={cn(
                    'size-1.5 rounded-full transition-colors',
                    index === step ? 'bg-primary' : 'bg-muted-foreground/30',
                  )}
                />
              ))}
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
            <button
              type="button"
              onClick={() => setStep((currentStep) => Math.max(0, currentStep - 1))}
              disabled={step === 0}
              className={cn(
                'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-3 text-sm font-medium transition-all outline-none',
                'hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
              )}
            >
              Voltar
            </button>

            {isLast ? (
              <Dialog.Close
                className={cn(
                  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground shadow-sm transition-all outline-none',
                  'hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50',
                )}
              >
                Concluir
              </Dialog.Close>
            ) : (
              <button
                type="button"
                onClick={() => setStep((currentStep) => Math.min(lastIndex, currentStep + 1))}
                className={cn(
                  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground shadow-sm transition-all outline-none',
                  'hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50',
                )}
              >
                Próximo
              </button>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
