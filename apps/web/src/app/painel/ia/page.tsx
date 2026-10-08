import type { Metadata } from 'next';
import Link from 'next/link';
import { BookOpen, Lock, Sparkles, UserRound } from 'lucide-react';

import {
  buttonVariants,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@smartatende/ui';
import { AiChat } from '@/components/painel/ai-chat';
import { listChatConversations } from '@/lib/ai/chat';
import { requireTenantSession } from '@/lib/analytics';
import { hasActiveSubscription } from '@/lib/subscription';

export const metadata: Metadata = { title: 'IA de atendimento' };

/**
 * Chat de IA do painel (Fase 3) — disponível só para planos ASSINADOS
 * (gate real no servidor, tanto aqui quanto na rota do chat). Sem
 * assinatura, o estado bloqueado é honesto e aponta para a seção de
 * planos; o botão nunca aparece quando não pode funcionar (spec §40).
 */
export default async function IAPage() {
  const user = await requireTenantSession();
  const hasSubscription = await hasActiveSubscription(user.tenant.id);

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">IA de atendimento</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Converse com a IA que atende os clientes da {user.tenant.name} e prepare respostas.
        </p>
      </section>

      {hasSubscription ? (
        <AiChat initialConversations={await listChatConversations(user.tenant.id, user.id)} />
      ) : (
        <section
          aria-label="Recurso bloqueado"
          className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-border/60 bg-card/60 px-6 py-16 text-center"
        >
          <span className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <Lock className="size-6" aria-hidden="true" />
          </span>
          <h3 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <Sparkles className="size-5 text-primary" aria-hidden="true" />
            Disponível nos planos assinados
          </h3>
          <p className="max-w-md text-sm text-muted-foreground">
            O chat com IA faz parte dos planos pagos do smartatende. Assine um plano para conversar
            com a IA da {user.tenant.name} e preparar o atendimento.
          </p>
          <Link href="/painel#planos" className={buttonVariants({ size: 'lg' })}>
            Ver planos
          </Link>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="border-border/60 bg-card/60">
          <CardHeader>
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <Sparkles className="size-5" aria-hidden="true" />
            </span>
            <CardTitle className="text-lg">Treinamento da IA</CardTitle>
            <CardDescription>
              O que a empresa faz, horários de funcionamento, serviços, endereço e formas de
              pagamento. A IA consulta em tempo real ao atender no WhatsApp e no chat.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/painel/configuracoes/empresa"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Editar dados da empresa
            </Link>
          </CardContent>
        </Card>

        <Card className="border-border/60 bg-card/60">
          <CardHeader>
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <BookOpen className="size-5" aria-hidden="true" />
            </span>
            <CardTitle className="text-lg">Conhecimento da IA</CardTitle>
            <CardDescription>
              Perguntas frequentes (FAQ) e políticas/regras de atendimento que a IA aplica. A IA
              consulta as listas na hora — nunca inventa nada.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/painel/ia/conhecimento"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Editar FAQ e políticas
            </Link>
          </CardContent>
        </Card>

        <Card className="border-border/60 bg-card/60">
          <CardHeader>
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <UserRound className="size-5" aria-hidden="true" />
            </span>
            <CardTitle className="text-lg">Personalidade da IA</CardTitle>
            <CardDescription>
              Nome, tom de voz, formalidade, emojis, tamanho das respostas e idioma da sua atendente
              virtual. Ela sempre deixa claro que é uma IA.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href="/painel/ia/agente"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Configurar personalidade
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
