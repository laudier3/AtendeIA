import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, buttonVariants } from '@atendeia/ui';
import { CheckCircle2, CircleDashed, Lock } from 'lucide-react';

import { DeleteConnectionButton } from '@/components/painel/delete-connection-button';
import { WhatsAppConnectionForm } from '@/components/painel/whatsapp-connection-form';
import { getIntegrationsStatus, requireTenantSession } from '@/lib/analytics';
import { getWhatsAppConnections } from '@/lib/whatsapp/connection';
import { hasActiveSubscription } from '@/lib/subscription';

export const metadata: Metadata = { title: 'Integrações' };

/**
 * Integrações (Fases 3–4). O WhatsApp agora é REAL e por tenant: conexões
 * do banco, criadas só com plano assinado (gate + limite revalidados no
 * servidor), com URL de webhook própria e verificação da Meta. Tokens
 * nunca aparecem aqui. OpenAI/Stripe/Resend seguem env-based (estado real
 * do servidor, spec §40: nunca fingir sucesso).
 */
export default async function IntegracoesPage() {
  const user = await requireTenantSession();
  const integrations = getIntegrationsStatus().filter(
    (integration) => integration.key !== 'whatsapp',
  );
  const connections = await getWhatsAppConnections(user.tenant.id);
  const hasSubscription = await hasActiveSubscription(user.tenant.id);

  const whatsappLimit = user.tenant.plan.limits['whatsappNumbers'] ?? 1;
  const used = connections.length;
  const reachedLimit = used >= whatsappLimit;

  const baseUrl = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '';

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Integrações</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Estado das conexões da {user.tenant.name} com serviços externos.
        </p>
      </section>

      {/* WhatsApp Business API — conexões reais por tenant */}
      <section aria-label="WhatsApp Business API">
        <div className="flex flex-col gap-4 rounded-2xl border border-border/60 bg-card/60 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="max-w-xl">
              <h3 className="text-base font-semibold tracking-tight">WhatsApp Business API</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Recebe mensagens do WhatsApp e responde com a IA. Necessário para o atendimento
                funcionar.
              </p>
            </div>
            {hasSubscription ? (
              <Badge className="bg-primary/15 text-primary ring-1 ring-primary/25">
                <CheckCircle2 data-icon="inline-start" className="size-3" aria-hidden="true" />
                {used} de {whatsappLimit} número(s)
              </Badge>
            ) : (
              <Badge variant="secondary">
                <Lock data-icon="inline-start" className="size-3" aria-hidden="true" />
                Plano assinado
              </Badge>
            )}
          </div>

          {!hasSubscription ? (
            <div className="flex flex-col items-start gap-3 rounded-xl border border-border/60 bg-background/40 px-4 py-5">
              <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
                Disponível nos planos assinados
              </p>
              <p className="text-sm text-muted-foreground">
                Assine um plano para conectar o WhatsApp da {user.tenant.name} e começar a atender
                seus clientes com a IA.
              </p>
              <Link href="/painel#planos" className={buttonVariants({ size: 'sm' })}>
                Ver planos
              </Link>
            </div>
          ) : (
            <>
              {!reachedLimit && (
                <WhatsAppConnectionForm key={used} limit={whatsappLimit} used={used} />
              )}
              {reachedLimit && (
                <p className="rounded-xl border border-border/60 bg-background/40 px-4 py-3 text-sm text-muted-foreground">
                  Limite de {whatsappLimit} número(s) do seu plano atingido. Remova uma conexão para
                  adicionar outra.
                </p>
              )}

              {connections.length > 0 && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold tracking-tight">Conexões</h4>
                  {connections.map((connection) => (
                    <div
                      key={connection.id}
                      className="rounded-xl border border-border/60 bg-background/40 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-sm font-medium">
                          Número {connection.phoneNumberId}
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            WABA {connection.businessAccountId}
                          </span>
                        </p>
                        <div className="flex items-center gap-2">
                          {connection.status === 'ACTIVE' ? (
                            <Badge className="bg-primary/15 text-primary ring-1 ring-primary/25">
                              <CheckCircle2
                                data-icon="inline-start"
                                className="size-3"
                                aria-hidden="true"
                              />
                              Conectada
                            </Badge>
                          ) : (
                            <Badge variant="secondary">
                              <CircleDashed
                                data-icon="inline-start"
                                className="size-3"
                                aria-hidden="true"
                              />
                              Verificação pendente
                            </Badge>
                          )}
                          <DeleteConnectionButton
                            connectionId={connection.id}
                            phoneNumberId={connection.phoneNumberId}
                          />
                        </div>
                      </div>

                      <div className="mt-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5">
                        <p className="text-xs font-medium text-foreground">
                          URL do webhook (configure no painel da Meta)
                        </p>
                        <code className="mt-1.5 block break-all text-xs text-muted-foreground">
                          {baseUrl}/api/webhooks/whatsapp/{connection.id}
                        </code>
                      </div>
                      <p className="mt-2 text-xs text-muted-foreground">
                        {connection.status === 'ACTIVE'
                          ? 'Webhook verificado. O processamento das mensagens chega na Fase 4 do projeto.'
                          : 'No painel da Meta, informe esta URL e o token de verificação escolhido acima, e envie um teste de verificação para ativar a conexão.'}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Demais integrações — estado real das variáveis do servidor */}
      <section aria-label="Estado das integrações" className="grid gap-4 md:grid-cols-2">
        {integrations.map((integration) => (
          <div
            key={integration.key}
            className="flex flex-col gap-3 rounded-2xl border border-border/60 bg-card/60 p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-semibold tracking-tight">{integration.name}</h3>
              {integration.configured ? (
                <Badge className="bg-primary/15 text-primary ring-1 ring-primary/25">
                  <CheckCircle2 data-icon="inline-start" className="size-3" aria-hidden="true" />
                  Conectada
                </Badge>
              ) : (
                <Badge variant="secondary">
                  <CircleDashed data-icon="inline-start" className="size-3" aria-hidden="true" />
                  Não configurada
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground">{integration.description}</p>
            <div className="mt-auto rounded-lg border border-border/60 bg-background/40 px-3 py-2.5">
              <p className="text-xs font-medium text-foreground">
                {integration.configured
                  ? 'Configurada nas variáveis de ambiente do servidor.'
                  : 'Para conectar, defina no servidor (arquivo .env):'}
              </p>
              {!integration.configured && (
                <code className="mt-1.5 block break-all text-xs text-muted-foreground">
                  {integration.envNames.join(', ')}
                </code>
              )}
            </div>
          </div>
        ))}
      </section>

      <p className="text-xs text-muted-foreground">
        As chaves ficam apenas no servidor — elas nunca aparecem nem são enviadas para o navegador.
      </p>
    </div>
  );
}
