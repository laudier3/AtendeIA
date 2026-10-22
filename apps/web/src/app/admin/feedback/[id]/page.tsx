import Link from 'next/link';
import { notFound } from 'next/navigation';

import { FeedbackTriageForm } from '@/components/admin/feedback-actions';
import { AdminBadge, AdminEmpty, AdminPageHeader } from '@/components/admin/admin-ui';
import { formatDateTime } from '@/lib/admin/admin-format';
import {
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_CATEGORY_VARIANTS,
  FEEDBACK_PRIORITY_LABELS,
  FEEDBACK_PRIORITY_VARIANTS,
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_STATUS_VARIANTS,
  type FeedbackPriority,
  type FeedbackStatus,
} from '@/lib/feedback/labels';
import {
  FEEDBACK_STATUS_CHANGE_ACTION,
  getAdminFeedbackDetail,
  listFeedbackAuditEvents,
} from '@/lib/feedback/feedback-core';

export const metadata = { title: 'Detalhe do feedback' };

type PageProps = { params: Promise<{ id: string }> };

/** Detalhe do feedback: conteúdo, autor/tenant, triagem (status/prioridade
 * com server action auditada) e histórico de triagem vindo do AuditLog. */
export default async function AdminFeedbackDetailPage({ params }: PageProps) {
  const { id } = await params;

  const [feedback, history] = await Promise.all([
    getAdminFeedbackDetail(id),
    listFeedbackAuditEvents(id),
  ]);
  if (!feedback) notFound();

  return (
    <div className="space-y-5">
      <div>
        <Link
          href="/admin/feedback"
          className="text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          ← Voltar para feedbacks
        </Link>
        <div className="mt-3">
          <AdminPageHeader
            title={feedback.title}
            description={`Enviado em ${formatDateTime(feedback.createdAt)}${
              feedback.sourcePage ? ` · origem ${feedback.sourcePage}` : ''
            }`}
          />
        </div>
      </div>

      <span className="flex flex-wrap gap-2">
        <AdminBadge variant={FEEDBACK_CATEGORY_VARIANTS[feedback.category]}>
          {FEEDBACK_CATEGORY_LABELS[feedback.category]}
        </AdminBadge>
        <AdminBadge variant={FEEDBACK_STATUS_VARIANTS[feedback.status]}>
          {FEEDBACK_STATUS_LABELS[feedback.status]}
        </AdminBadge>
        <AdminBadge variant={FEEDBACK_PRIORITY_VARIANTS[feedback.priority]}>
          Prioridade {FEEDBACK_PRIORITY_LABELS[feedback.priority]}
        </AdminBadge>
        {feedback.satisfaction !== null && (
          <AdminBadge variant="outline">Satisfação ★ {feedback.satisfaction}/5</AdminBadge>
        )}
      </span>

      <section aria-label="Descrição" className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Descrição</h3>
        <p className="rounded-2xl border border-border/60 bg-card/60 px-4 py-3 text-sm whitespace-pre-wrap leading-relaxed">
          {feedback.description}
        </p>
      </section>

      <section aria-label="Autor" className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Autor</h3>
        <p className="text-sm text-muted-foreground">
          {feedback.user ? (
            <>
              {feedback.user.name} · {feedback.user.email}
            </>
          ) : (
            'autor removido'
          )}
          {feedback.tenant ? ` · empresa ${feedback.tenant.name}` : ''}
        </p>
      </section>

      <section
        aria-label="Triagem"
        className="space-y-3 rounded-2xl border border-border/60 bg-card/60 p-4"
      >
        <h3 className="text-sm font-semibold text-foreground">Triagem</h3>
        <FeedbackTriageForm
          feedbackId={feedback.id}
          status={feedback.status as FeedbackStatus}
          priority={feedback.priority as FeedbackPriority}
        />
      </section>

      <section aria-label="Histórico de triagem" className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Histórico</h3>
        {history.length === 0 ? (
          <AdminEmpty
            title="Sem mudanças de triagem ainda"
            hint="As transições de status/prioridade aparecem aqui (registradas no log de auditoria)."
          />
        ) : (
          <div className="divide-y divide-border/50 rounded-2xl border border-border/60 bg-card/60 px-2 py-1">
            {history.map((event, index) => {
              const isStatus = event.action === FEEDBACK_STATUS_CHANGE_ACTION;
              const from = isStatus
                ? (FEEDBACK_STATUS_LABELS[event.previous as FeedbackStatus] ?? event.previous)
                : (FEEDBACK_PRIORITY_LABELS[event.previous as FeedbackPriority] ?? event.previous);
              const next = isStatus
                ? (FEEDBACK_STATUS_LABELS[event.next as FeedbackStatus] ?? event.next)
                : (FEEDBACK_PRIORITY_LABELS[event.next as FeedbackPriority] ?? event.next);
              return (
                <p
                  key={`${event.at.getTime()}-${index}`}
                  className="px-3 py-2.5 text-xs text-muted-foreground"
                >
                  {isStatus ? 'Status' : 'Prioridade'}: <strong>{from ?? '—'}</strong> →{' '}
                  <strong>{next ?? '—'}</strong>
                  {event.admin ? ` · por ${event.admin.name}` : ''} · {formatDateTime(event.at)}
                </p>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
