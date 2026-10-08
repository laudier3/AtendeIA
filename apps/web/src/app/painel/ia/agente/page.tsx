import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, UserRound } from 'lucide-react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@smartatende/ui';
import { AgentForm } from '@/components/painel/ia/agent-form';
import { getOrCreateDefaultAgent } from '@/lib/ai/agent-store';
import { requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Personalidade da IA' };

/**
 * Personalidade da IA (spec §7): o mesmo agente usado no WhatsApp e no
 * chat do painel (getOrCreateDefaultAgent — a linha ativa do tenant).
 * A permissão real é da server action; aqui o formulário só é exibido.
 */
export default async function AgenteIAPage() {
  const user = await requireTenantSession();
  const agent = await getOrCreateDefaultAgent(user.tenant.id, user.tenant.name);

  return (
    <div className="space-y-4">
      <Link
        href="/painel/ia"
        className="inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Voltar para IA de atendimento
      </Link>

      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Personalidade da IA</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Como a atendente virtual da {user.tenant.name} fala com os clientes: nome, tom,
          personalidade, emojis, tamanho das respostas e idioma.
        </p>
      </section>

      <Card className="border-border/60 bg-card/60">
        <CardHeader>
          <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <UserRound className="size-5" aria-hidden="true" />
          </span>
          <CardTitle className="text-lg">Atendente virtual</CardTitle>
          <CardDescription>
            Essas preferências valem para o atendimento no WhatsApp e no chat do painel. A IA
            consulta os dados da empresa e o conhecimento por ferramentas — nunca inventa.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AgentForm
            initial={{
              name: agent.name,
              personality: agent.personality,
              tone: agent.tone,
              language: agent.language,
              objective: agent.objective,
              useEmojis: agent.useEmojis,
              responseLength:
                agent.responseLength === 'curto' || agent.responseLength === 'longo'
                  ? agent.responseLength
                  : 'medio',
            }}
          />
        </CardContent>
      </Card>
    </div>
  );
}
