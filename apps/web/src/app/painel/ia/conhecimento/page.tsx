import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, BookOpen, ShieldCheck } from 'lucide-react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@smartatende/ui';
import { FaqForm, PoliciesForm } from '@/components/painel/ia/knowledge-forms';
import { listFaqItems, listPolicyItems } from '@/lib/ai/knowledge-core';
import { requireTenantSession } from '@/lib/analytics';

export const metadata: Metadata = { title: 'Conhecimento da IA' };

/**
 * Conhecimento da IA (evolução da IA por empresa): editor de FAQ e de
 * políticas/regras. As listas alimentam as tools EXISTENTES do agente
 * (get_faq, get_business_info) — a IA consulta em tempo real por
 * function calling, nunca por prompt gigante. A permissão real é da
 * server action (revalidada no servidor); aqui os formulários só são
 * exibidos.
 */
export default async function ConhecimentoIAPage() {
  const user = await requireTenantSession();
  const [faq, policies] = await Promise.all([
    listFaqItems(user.tenant.id),
    listPolicyItems(user.tenant.id),
  ]);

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
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Conhecimento da IA</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          O que a IA da {user.tenant.name} deve saber: respostas prontas para perguntas frequentes e
          as políticas/regras que ela aplica no atendimento. Nada é inventado — a IA consulta estas
          listas em tempo real.
        </p>
      </section>

      <Card className="border-border/60 bg-card/60">
        <CardHeader>
          <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <BookOpen className="size-5" aria-hidden="true" />
          </span>
          <CardTitle className="text-lg">Perguntas frequentes (FAQ)</CardTitle>
          <CardDescription>
            Respostas que a IA usa quando o cliente pergunta — a tool get_faq consulta esta lista no
            momento do atendimento. Salvar substitui a lista inteira.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FaqForm initial={faq} />
        </CardContent>
      </Card>

      <Card className="border-border/60 bg-card/60">
        <CardHeader>
          <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <ShieldCheck className="size-5" aria-hidden="true" />
          </span>
          <CardTitle className="text-lg">Políticas e regras de atendimento</CardTitle>
          <CardDescription>
            Regras que a IA segue sempre (troca, garantia, prazos, condições…) — a tool
            get_business_info consulta esta lista. Os dados institucionais ficam em “Dados da
            empresa” e não são alterados aqui.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <PoliciesForm initial={policies} />
        </CardContent>
      </Card>
    </div>
  );
}
