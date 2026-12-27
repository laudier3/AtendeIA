import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, buttonVariants } from '@smartatende/ui';
import { CheckCircle2, CircleDashed, ExternalLink, Lock, LogIn, PauseCircle } from 'lucide-react';

import { CopyButton } from '@/components/painel/copy-button';
import { DeleteConnectionButton } from '@/components/painel/delete-connection-button';
import { EvolutionConnectCard } from '@/components/painel/evolution-connect-card';
import { WhatsAppConnectionForm } from '@/components/painel/whatsapp-connection-form';
import { isSuperAdmin } from '@/lib/admin/authz';
import { getIntegrationsStatus, requireTenantSession } from '@/lib/analytics';
import { getEvolutionInstance } from '@/lib/evolution/evolution-instance';
import { hasActiveSubscription } from '@/lib/subscription';
import { getWhatsAppConnections, tokenExpiryState } from '@/lib/whatsapp/connection';
import { formatBrPhone } from '@/lib/whatsapp/discovery';
import { VerifyTokenReveal } from '@/components/painel/verify-token-reveal';
import { metaAppCredentials } from '@/lib/whatsapp/meta-app';

export const metadata: Metadata = { title: 'Integrações' };

/**
 * Banners do fluxo OAuth "Entrar com Facebook" (Fase 9): o callback
 * redireciona com ?oauth=/?motivo= — textos FIXOS por código, nunca echo
 * de erro da Meta. Valores desconhecidos não renderizam nada.
 */
type OAuthBanner = { tone: 'success' | 'info' | 'error'; text: string };

const OAUTH_ERRO_TEXTS: Record<string, string> = {
  estado: 'Não foi possível validar a solicitação. Tente novamente.',
  codigo: 'A autorização com o Facebook expirou. Clique em Conectar novamente.',
  rede: 'Não foi possível falar com o Facebook agora. Tente em instantes.',
  token: 'Não foi possível obter um token durável do Facebook. Tente novamente.',
  plano: 'Assine um plano para conectar o WhatsApp.',
  limite: 'Limite de números do seu plano atingido.',
  duplicado: 'Este número já está conectado neste painel.',
  limite_tentativas: 'Muitas tentativas. Aguarde alguns minutos.',
  permissao: 'Seu perfil não tem permissão para conectar integrações.',
  config: 'O app da Meta não está configurado para login. Contate o suporte.',
  interno: 'Algo deu errado ao conectar. Tente novamente em instantes.',
};

function oauthBanner(oauth: string | undefined, motivo: string | undefined): OAuthBanner | null {
  if (!oauth) return null;
  if (oauth === 'ok') {
    return { tone: 'success', text: 'WhatsApp conectado com sucesso via Facebook.' };
  }
  if (oauth === 'denied') {
    return { tone: 'info', text: 'Autorização cancelada no Facebook. Nada foi alterado.' };
  }
  if (oauth === 'nenhum_numero') {
    return {
      tone: 'info',
      text: 'Nenhum número do WhatsApp encontrado nesta conta. Use a configuração manual.',
    };
  }
  if (oauth === 'expirado') {
    return {
      tone: 'info',
      text: 'A escolha do número expirou. Clique em Conectar com Facebook novamente.',
    };
  }
  if (oauth === 'erro') {
    return {
      tone: 'error',
      text: (motivo ? OAUTH_ERRO_TEXTS[motivo] : undefined) ?? OAUTH_ERRO_TEXTS['interno'] ?? '',
    };
  }
  return null;
}

/**
 * Integrações (Fases 3–4 + 7 + 9). O WhatsApp é REAL e por tenant: conexões
 * do banco, criadas só com plano assinado (gate + limite revalidados no
 * servidor), com URL de webhook própria e verificação da Meta. Fase 7:
 * conexão em 1 clique (só o token), verify token GERADO no servidor e —
 * com o app da Meta no env — webhook configurado automaticamente. Fase 9:
 * "Entrar com Facebook" (OAuth) — o cliente autoriza a conta da Meta DELE
 * e o número conecta sozinho. O token de ACESSO nunca aparece aqui; o de
 * verificação fica visível de propósito (a Meta exige colar na configuração
 * manual). DeepSeek/Stripe/Resend seguem env-based (estado real do
 * servidor, spec §40: nunca fingir sucesso) e são exibidos SÓ para o
 * SUPER_ADMIN do SaaS — os clientes veem apenas o WhatsApp (do tenant).
 */
export default async function IntegracoesPage({
  searchParams,
}: {
  searchParams: Promise<{ oauth?: string; motivo?: string }>;
}) {
  const user = await requireTenantSession();
  // Estado das integrações de SERVIDOR (DeepSeek/Stripe/Resend) é dado do
  // SaaS — visível SÓ para o admin do SaaS (SUPER_ADMIN), nunca para os
  // clientes (papéis de tenant). O WhatsApp, esse sim, é por tenant e
  // continua visível para todos.
  const admin = isSuperAdmin(user);
  const integrations = admin
    ? getIntegrationsStatus().filter((integration) => integration.key !== 'whatsapp')
    : [];
  const connections = await getWhatsAppConnections(user.tenant.id);
  const evolutionInstance = await getEvolutionInstance(user.tenant.id);
  const hasSubscription = await hasActiveSubscription(user.tenant.id);
  const { oauth, motivo } = await searchParams;
  const banner = oauthBanner(oauth, motivo);

  // Limite COMPARTILHADO entre Meta e Evolution (whatsappNumbers do
  // plano): o canal por QR não dá número extra ao tenant.
  const whatsappLimit = user.tenant.plan.limits['whatsappNumbers'] ?? 1;
  const used = connections.length + (evolutionInstance ? 1 : 0);
  const reachedLimit = used >= whatsappLimit;

  const baseUrl = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '';
  const autoWebhookAvailable = metaAppCredentials() !== null;
  const authSecret = process.env.AUTH_SECRET;
  const facebookAvailable = autoWebhookAvailable && Boolean(authSecret);

  return (
    <div className="space-y-5">
      <section aria-label="Título">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Integrações</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {admin
            ? `Estado das conexões da ${user.tenant.name} com serviços externos.`
            : `Conecte o WhatsApp da ${user.tenant.name} para a IA atender seus clientes.`}
        </p>
      </section>

      {banner ? (
        <p
          role="alert"
          className={
            banner.tone === 'error'
              ? 'rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive'
              : banner.tone === 'success'
                ? 'rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-primary'
                : 'rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-sm text-muted-foreground'
          }
        >
          {banner.text}
        </p>
      ) : null}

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
                <>
                  {facebookAvailable && (
                    <div className="flex flex-col items-start gap-3 rounded-xl border border-border/60 bg-background/40 px-4 py-5">
                      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                        <LogIn className="size-4 text-muted-foreground" aria-hidden="true" />
                        Conectar com Facebook
                      </p>
                      <p className="text-sm text-muted-foreground">
                        Entre com a sua conta da Meta e conecte o número do WhatsApp em poucos
                        cliques — sem copiar tokens.
                      </p>
                      <Link
                        href="/api/whatsapp/oauth/start"
                        className={buttonVariants({ size: 'sm' })}
                      >
                        <LogIn data-icon="inline-start" className="size-3" aria-hidden="true" />
                        Conectar com Facebook
                      </Link>
                    </div>
                  )}
                  <WhatsAppConnectionForm
                    key={used}
                    limit={whatsappLimit}
                    used={used}
                    autoWebhookAvailable={autoWebhookAvailable}
                  />
                </>
              )}
              {reachedLimit && (
                <p className="rounded-xl border border-border/60 bg-background/40 px-4 py-3 text-sm text-muted-foreground">
                  Limite de {whatsappLimit} número(s) do seu plano atingido. Remova uma conexão para
                  adicionar outra.
                </p>
              )}

              <p className="rounded-xl border border-border/60 bg-background/40 px-4 py-3 text-xs text-muted-foreground">
                A conexão usa a API oficial da Meta (WhatsApp Business Platform). O custo das
                mensagens é cobrado pela Meta por conversa iniciada, conforme a tabela oficial dela
                — não passa pelo smartatende. A cota de mensagens/mês e o limite de números do seu
                plano aparecem na aba Planos.
              </p>

              {connections.length > 0 && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold tracking-tight">Conexões</h4>{' '}
                  {connections.map((connection) => {
                    // Nada de segredo aqui: só nome + telefone. O token de
                    // verificação NÃO é decriptado neste render — a
                    // revelação é sob demanda (server action + auditoria).
                    const phoneLabel = connection.phone
                      ? formatBrPhone(connection.phone)
                      : /^55\d{10,11}$/.test(connection.phoneNumberId)
                        ? formatBrPhone(connection.phoneNumberId)
                        : null;
                    // Expiração do token (debug_token, Fase 9): o aviso
                    // ANTES do estouro evita a IA parar de responder do
                    // nada — reconectar é simples (remover + conectar).
                    // Date.now() fica no helper (fora do render — pureza).
                    const expiry = tokenExpiryState(connection.tokenExpiresAt);

                    return (
                      <div
                        key={connection.id}
                        className="rounded-xl border border-border/60 bg-background/40 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <p className="text-sm font-medium">
                            {connection.displayName ?? 'Número'}{' '}
                            {phoneLabel ? <span className="font-normal">{phoneLabel}</span> : null}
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
                            ) : connection.status === 'PAUSED' ? (
                              <Badge variant="secondary">
                                <PauseCircle
                                  data-icon="inline-start"
                                  className="size-3"
                                  aria-hidden="true"
                                />
                                Pausada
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

                        {connection.status === 'PAUSED' ? (
                          <p
                            role="status"
                            className="mt-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-sm text-muted-foreground"
                          >
                            Integração pausada porque a assinatura foi cancelada. Reative um plano
                            para religar automaticamente — o número e a configuração ficam salvos.
                          </p>
                        ) : expiry === 'expired' ? (
                          <p
                            role="alert"
                            className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                          >
                            O token desta conexão expirou e a IA parou de responder neste número.
                            Remova a conexão e conecte o WhatsApp novamente.
                          </p>
                        ) : expiry === 'expiring-soon' ? (
                          <p
                            role="status"
                            className="mt-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-sm text-muted-foreground"
                          >
                            A autorização deste número expira em breve — remova a conexão e conecte
                            novamente para renovar o acesso.
                          </p>
                        ) : null}

                        <details className="mt-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5">
                          <summary className="cursor-pointer text-xs font-medium text-foreground">
                            Configurações avançadas (webhook)
                          </summary>
                          <div className="mt-2 space-y-2.5">
                            <p className="rounded-md border border-amber-300/40 bg-amber-300/10 px-2 py-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                              Área técnica — só mexa aqui se for configurar o webhook manualmente no
                              painel da Meta. O token é um segredo: revelar fica registrado na
                              auditoria da conta.
                            </p>
                            <div>
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-medium text-foreground">
                                  URL do webhook
                                </p>
                                <CopyButton
                                  value={`${baseUrl}/api/webhooks/whatsapp/${connection.id}`}
                                />
                              </div>
                              <code className="mt-1.5 block break-all text-xs text-muted-foreground">
                                {baseUrl}/api/webhooks/whatsapp/{connection.id}
                              </code>
                            </div>
                            <div>
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-medium text-foreground">
                                  Identificação (Meta)
                                </p>
                              </div>
                              <code className="mt-1.5 block break-all text-xs text-muted-foreground">
                                Número {connection.phoneNumberId} · Conta{' '}
                                {connection.businessAccountId}
                              </code>
                            </div>
                            <VerifyTokenReveal connectionId={connection.id} />
                          </div>
                        </details>
                        <p className="mt-2 text-xs text-muted-foreground">
                          {connection.status === 'ACTIVE'
                            ? 'Webhook verificado. A IA responde automaticamente às mensagens recebidas neste número.'
                            : 'No painel da Meta, informe esta URL e o token de verificação acima, e envie um teste de verificação para ativar a conexão.'}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* WhatsApp via QR Code (Evolution API) — canal ALTERNATIVO à
                  Cloud API da Meta, mesmo atendimento de IA. O card é
                  client: faz polling do estado e mostra o QR ao vivo. */}
              <div className="mt-2 space-y-3 border-t border-border/60 pt-4">
                <div className="max-w-xl">
                  <h4 className="text-sm font-semibold tracking-tight">WhatsApp via QR Code</h4>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Alternativa à Business API: conecte um número escaneando um QR Code com o
                    WhatsApp (sem token e sem configuração na Meta). A IA atende normalmente — um
                    canal não exclui o outro.
                  </p>
                </div>
                <EvolutionConnectCard
                  hasSubscription={hasSubscription}
                  reachedLimit={reachedLimit}
                />
              </div>
            </>
          )}
        </div>
      </section>

      {/* Como integrar a API do WhatsApp — vídeo oficial da Meta e links
          úteis. Visível para TODOS os usuários do tenant (material de
          apoio ao passo a passo, não dado do SaaS). O iframe usa o domínio
          privacy-enhanced (youtube-nocookie), liberado no frame-src do
          proxy; os links abrem em nova aba (rel=noopener). */}
      <section aria-label="Como integrar a API do WhatsApp">
        <div className="flex flex-col gap-4 rounded-2xl border border-border/60 bg-card/60 p-5">
          <div className="max-w-xl">
            <h3 className="text-base font-semibold tracking-tight">
              Como integrar a API do WhatsApp
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Assista ao vídeo oficial da Meta explicando a plataforma do WhatsApp Business e use os
              links abaixo para preparar sua conta antes de conectar.
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-border/60 bg-background/40">
            <iframe
              className="aspect-video w-full"
              src="https://www.youtube-nocookie.com/embed/CEt_KMMv3V8"
              title="Vídeo: Get Started with the New WhatsApp Business Platform (Meta Developers)"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              loading="lazy"
            />
          </div>

          <div className="space-y-2.5">
            <h4 className="text-sm font-semibold tracking-tight">Links úteis</h4>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <li>
                <a
                  href="https://facebook.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-full items-start gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2.5 text-sm font-medium text-primary transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <ExternalLink className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  Facebook
                </a>
              </li>
              <li>
                <a
                  href="https://developers.facebook.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-full items-start gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2.5 text-sm font-medium text-primary transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <ExternalLink className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  Meta Developers
                </a>
              </li>
              <li>
                <a
                  href="https://business.facebook.com/latest/settings/business_users/?nav_ref=bm_settings_redirect_migration&bm_redirect_migration=true&business_id=4485792748328298"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-full items-start gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2.5 text-sm font-medium text-primary transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <ExternalLink className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  Meta Business
                </a>
              </li>
              <li>
                <a
                  href="https://chipsms.com.br/cadastro/?indicacao=onshopsstore@gmail.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-full items-start gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2.5 text-sm font-medium text-primary transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <ExternalLink className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  ChipSMS — número virtual
                </a>
              </li>
            </ul>
            <p className="text-xs text-muted-foreground">
              No Facebook você gerencia sua conta; no Meta Developers cria o app e configura o
              WhatsApp Business Platform; no Meta Business gerencia o portfólio empresarial
              (Business Manager); no ChipSMS você cria um número virtual para o WhatsApp. Os links
              abrem em uma nova aba.
            </p>
          </div>
        </div>
      </section>

      {/* Demais integrações — estado real das variáveis do servidor,
          visível SÓ para o admin do SaaS (dado do SaaS, não do tenant) */}
      {admin && (
        <details className="rounded-2xl border border-border/60 bg-card/60 p-4 sm:p-5">
          <summary className="cursor-pointer text-sm font-semibold tracking-tight">
            Configurações avançadas — equipe smartatende
          </summary>
          <p className="mt-2 text-xs text-muted-foreground">
            Estado das integrações do servidor (visível só para a equipe interna do SaaS). Não
            altere sem necessidade — mexa aqui apenas para diagnosticar integrações.
          </p>
          <section aria-label="Estado das integrações" className="mt-3 grid gap-4 md:grid-cols-2">
            {integrations.map((integration) => (
              <div
                key={integration.key}
                className="flex flex-col gap-3 rounded-2xl border border-border/60 bg-card/60 p-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <h3 className="text-base font-semibold tracking-tight">{integration.name}</h3>
                  {integration.configured ? (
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
        </details>
      )}

      {admin && (
        <p className="text-xs text-muted-foreground">
          As chaves ficam apenas no servidor — elas nunca aparecem nem são enviadas para o
          navegador.
        </p>
      )}
    </div>
  );
}
