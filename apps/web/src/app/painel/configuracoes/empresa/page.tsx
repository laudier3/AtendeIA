import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Bot, Lock, Sparkles } from 'lucide-react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@smartatende/ui';
import { CompanyInfoForm } from '@/components/painel/company-info-form';
import { CompanyAiExtrasForm } from '@/components/painel/company-setup/company-ai-extras';
import { CompanyIdentityForm } from '@/components/painel/company-setup/company-identity-form';
import { getCompanyInfo } from '@/lib/ai/company-info-core';
import { canManageTenant, requireTenantSession } from '@/lib/analytics';
import { getCompanyConfigOverview } from '@/lib/company-config-core';

export const metadata: Metadata = { title: 'Dados da empresa' };

/**
 * Dados da empresa para a IA (Fase 9): formulário estruturado que
 * alimenta as tools do agente (get_services, get_business_info,
 * get_working_hours) — consultadas em tempo real no atendimento do
 * WhatsApp e no chat de IA do painel. A permissão real é da server
 * action (revalidada no servidor); aqui o formulário só é exibido.
 *
 * Out/2026 (sincronização com o modal): 'Sobre a empresa'/'Endereço' do
 * form e a descrição/endereço da identidade são OS MESMOS campos
 * (CompanyConfig é a fonte única) — editar em um lugar reflete no outro.
 * Saudação/apresentação/regras de humano também são editáveis aqui, pela
 * MESMA fonte do passo 2 do modal.
 */
export default async function EmpresaDadosPage() {
  const user = await requireTenantSession();
  const info = await getCompanyInfo(user.tenant.id);
  const canEdit = canManageTenant(user.tenant.role);
  const configOverview = canEdit ? await getCompanyConfigOverview(user.tenant.id) : null;

  return (
    <div className="space-y-4">
      <Link
        href="/painel/configuracoes"
        className="inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Voltar para configurações
      </Link>

      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">
          Dados da empresa para a IA
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          A IA consulta essas informações em tempo real para atender seus clientes no WhatsApp e no
          chat do painel.
        </p>
      </section>

      <Card className="border-border/60 bg-card/60">
        <CardHeader>
          <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
            <Sparkles className="size-5" aria-hidden="true" />
          </span>
          <CardTitle className="text-lg">Informações da empresa</CardTitle>
          <CardDescription>
            O que a IA deve saber para responder corretamente: apresentação, endereço, contato,
            horários e pagamento. “Sobre a empresa” e “Endereço” são os MESMOS campos da identidade
            abaixo — sempre sincronizados.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CompanyInfoForm initial={info} />
          {!canEdit && (
            <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Lock className="size-3.5" aria-hidden="true" />
              Apenas Dono, Admin e Gerente podem alterar os dados da empresa.
            </p>
          )}
        </CardContent>
      </Card>

      {configOverview && (
        <Card className="border-border/60 bg-card/60">
          <CardHeader>
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <Sparkles className="size-5" aria-hidden="true" />
            </span>
            <CardTitle className="text-lg">Identidade da empresa</CardTitle>
            <CardDescription>
              Segmento, contato e endereço usados pela IA e pelo modal de configuração — o form
              acima e o modal leem os MESMOS campos. Editar aqui desfaz a revisão (o assistente pede
              para concluir de novo).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CompanyIdentityForm initial={configOverview.identity} />
          </CardContent>
        </Card>
      )}

      {configOverview && (
        <Card className="border-border/60 bg-card/60">
          <CardHeader>
            <span className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <Bot className="size-5" aria-hidden="true" />
            </span>
            <CardTitle className="text-lg">Saudação e apresentação da IA</CardTitle>
            <CardDescription>
              Mesmos campos do passo “IA” do modal de configuração — a IA usa na primeira mensagem,
              ao apresentar a empresa e ao encaminhar para humano. Editar aqui desfaz a revisão.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <CompanyAiExtrasForm initial={configOverview.ai} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
