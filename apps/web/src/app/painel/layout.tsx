import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { PlansModal } from '@/components/painel/plans-modal';
import { RatingPromptDialog } from '@/components/painel/rating-dialog';
import { CompanySetupProvider } from '@/components/painel/company-setup/company-setup-provider';
import { PainelShell } from '@/components/painel/shell';
import { FeedbackDialog } from '@/components/shared/feedback-dialog';
import { OfflineBanner } from '@/components/shared/offline-banner';
import { SupportChatWidget } from '@/components/shared/support-chat-widget';
import { getOrCreateDefaultAgent } from '@/lib/ai/agent-store';
import { canManageTenant, getUnreadConversations, requireTenantSession } from '@/lib/analytics';
import { getCompanyConfigOverview } from '@/lib/company-config-core';
import { getUnreadNotifications } from '@/lib/notifications-core';
import { isPlansModalDismissed } from '@/lib/plan-modal';
import { getRatingPromptStatus } from '@/lib/rating/rating-core';
import { getPlans, hasActiveSubscription } from '@/lib/subscription';
import { listSupportFaqItems } from '@/lib/support-faq';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: { default: 'Painel — smartatende', template: '%s — smartatende' },
};

/**
 * Layout do painel (Fase 4): sessão validada no SERVIDOR a cada request
 * (o proxy só dá o redirect otimista). Todas as rotas abaixo de /painel
 * herdam este gate + a casca (sidebar/header) com dados reais de não
 * lidas do tenant do usuário logado — nunca de outro tenant.
 *
 * Fase 3: o modal de planos é montado aqui quando o tenant NÃO tem plano
 * assinado e o usuário ainda não dispensou nesta sessão — decisão sempre
 * no servidor (gate real de assinatura, spec §13).
 */
export default async function PainelLayout({ children }: { children: ReactNode }) {
  const user = await requireTenantSession();
  // Profissional (spec de evolução §6) NÃO entra no painel da empresa:
  // a área dele é /profissional, com permissões próprias no servidor.
  if (user.tenant.role === 'PROFESSIONAL') redirect('/profissional');
  const [unread, appNotifications] = await Promise.all([
    getUnreadConversations(user.tenant.id, 10),
    getUnreadNotifications(user.tenant.id, 10),
  ]);

  const [hasSubscription, dismissed, supportFaq] = await Promise.all([
    hasActiveSubscription(user.tenant.id),
    isPlansModalDismissed(),
    listSupportFaqItems(),
  ]);
  const showPlansModal = !hasSubscription && !dismissed;
  const plans = showPlansModal ? await getPlans() : [];
  // Modal de avaliação: estado no SERVIDOR (User.preferences) — avaliou,
  // nunca mais; "Agora não", só amanhã. Decidido por request, no servidor.
  const showRatingPrompt = (await getRatingPromptStatus(user.id)) === 'show' && !showPlansModal;

  // Configuração obrigatória da empresa (out/2026): só quem gerencia o
  // tenant. O overview (status EFETIVO + requisitos + contagens) é decidido
  // no SERVIDOR a cada request — o modal do client só apresenta. Não abre
  // junto com o modal de planos (evita dois modais empilhados); o timer de
  // 5 min do provider cuida da reabertura enquanto a empresa não tem
  // nenhum dado salvo (depois disso só abre manualmente).
  const canManage = canManageTenant(user.tenant.role);
  const companyOverview = canManage ? await getCompanyConfigOverview(user.tenant.id) : null;
  const companyAgent = canManage
    ? await getOrCreateDefaultAgent(user.tenant.id, user.tenant.name)
    : null;

  return (
    <>
      {companyOverview && companyAgent ? (
        <CompanySetupProvider
          initialStatus={companyOverview.status}
          initialOverview={companyOverview}
          agent={{
            name: companyAgent.name,
            personality: companyAgent.personality,
            tone: companyAgent.tone,
            language: companyAgent.language,
            objective: companyAgent.objective,
            useEmojis: companyAgent.useEmojis,
            responseLength: companyAgent.responseLength as 'curto' | 'medio' | 'longo',
          }}
          autoOpen={!showPlansModal}
        >
          <PainelShell user={user} unread={unread} appNotifications={appNotifications}>
            {children}
          </PainelShell>
          <OfflineBanner />
          {showPlansModal && plans.length > 0 && (
            <PlansModal
              plans={plans}
              canSubscribe={canManageTenant(user.tenant.role)}
              tenantName={user.tenant.name}
            />
          )}
        </CompanySetupProvider>
      ) : (
        <>
          <PainelShell user={user} unread={unread} appNotifications={appNotifications}>
            {children}
          </PainelShell>
          <OfflineBanner />
          {showPlansModal && plans.length > 0 && (
            <PlansModal
              plans={plans}
              canSubscribe={canManageTenant(user.tenant.role)}
              tenantName={user.tenant.name}
            />
          )}
        </>
      )}
      {/* Chat de suporte do SaaS — todos os usuários do painel (sem gate de
       * assinatura); FAQ ativa vem do banco a cada request (editor /admin/faq).
       * Painel também oferece envio de feedback (usuário autenticado). */}
      <SupportChatWidget
        faq={supportFaq.map((item) => ({ id: item.id, question: item.question }))}
        feedbackLink
      />
      {/* Diálogo de envio de feedback (abre pelo menu do usuário ou pelo
       * link do chat de suporte; montado no layout para sobreviver à
       * navegação). */}
      <FeedbackDialog />
      {/* Modal de avaliação do painel — 1x por dia, para sempre após
       * avaliar (estado no servidor, decidido acima). */}
      <RatingPromptDialog shouldShow={showRatingPrompt} />
    </>
  );
}
