'use client';

import { useActionState, useTransition, useState } from 'react';
import { useRouter } from 'next/navigation';

import { cn } from '@smartatende/ui';

import {
  createSupportFaqAction,
  deleteSupportFaqAction,
  toggleSupportFaqActiveAction,
  updateSupportFaqAction,
  type SupportFaqAdminState,
} from '@/app/actions/support-faq';

/**
 * Ações administrativas (mutations via API + auditoria no servidor).
 * O estado real sempre vem do backend — estas são apenas gatilhos.
 * Feedback inline (sem sistema de toast no projeto) + refresh do router.
 */

function useAdminAction() {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const router = useRouter();

  function run(path: string, init: RequestInit = {}): void {
    setMessage(null);
    startTransition(async () => {
      try {
        const response = await fetch(path, {
          ...init,
          headers: { 'Content-Type': 'application/json', ...init.headers },
        });
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
        };
        if (!response.ok) {
          setMessage(body.error ?? 'Não foi possível concluir a ação.');
          return;
        }
        setMessage(body.message ?? 'Ação concluída.');
        router.refresh();
      } catch {
        setMessage('Falha de rede. Tente novamente.');
      }
    });
  }

  return { pending, message, run };
}

const BTN = cn(
  'rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium outline-none transition-colors',
  'hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
);

/** Bloquear/desbloquear usuário (spec §6). */
export function UserBlockButton({ userId, blocked }: { userId: string; blocked: boolean }) {
  const { pending, message, run } = useAdminAction();
  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          run(`/api/admin/users/${userId}`, {
            method: 'PATCH',
            body: JSON.stringify({ blocked: !blocked }),
          })
        }
        className={BTN}
      >
        {pending ? '…' : blocked ? 'Desbloquear' : 'Bloquear'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/** Cancelar assinatura na hora (admin → Assinaturas). Corte imediato:
 *  pausa a integração WhatsApp do tenant e cancela na Stripe. */
export function CancelSubscriptionButton({ subscriptionId }: { subscriptionId: string }) {
  const { pending, message, run } = useAdminAction();
  // Cancelar é irreversível no painel (reassinar é do lado do cliente) —
  // segundo clique confirma, ou "Voltar" desfaz a intenção.
  const [confirming, setConfirming] = useState(false);

  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (!confirming) {
            setConfirming(true);
            return;
          }
          setConfirming(false);
          run(`/api/admin/subscriptions/${subscriptionId}`, {
            method: 'PATCH',
            body: JSON.stringify({ cancel: true }),
          });
        }}
        className={cn(
          BTN,
          confirming && 'border-rose-500/60 bg-rose-500/10 text-rose-600 hover:bg-rose-500/15',
        )}
      >
        {pending ? '…' : confirming ? 'Confirmar cancelamento' : 'Cancelar'}
      </button>
      {confirming && (
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
          className={BTN}
        >
          Voltar
        </button>
      )}
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/** Ativar/desativar afiliado (spec §29). */
export function AffiliateStatusButton({
  affiliateId,
  status,
}: {
  affiliateId: string;
  status: 'ACTIVE' | 'DISABLED';
}) {
  const { pending, message, run } = useAdminAction();
  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          run(`/api/admin/affiliates/${affiliateId}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }),
          })
        }
        className={BTN}
      >
        {pending ? '…' : status === 'ACTIVE' ? 'Desativar' : 'Ativar'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/** Revelar chave PIX do afiliado (auditado — spec §28). */
export function RevealPixButton({ affiliateId }: { affiliateId: string }) {
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={async () => {
          if (key) {
            setKey(null);
            return;
          }
          setPending(true);
          setError(null);
          try {
            const response = await fetch(`/api/admin/affiliates/${affiliateId}/reveal-pix`, {
              method: 'POST',
            });
            const body = (await response.json()) as { key?: string; error?: string };
            if (!response.ok) {
              setError(body.error ?? 'Não foi possível revelar a chave.');
              return;
            }
            setKey(body.key ?? null);
          } catch {
            setError('Falha de rede. Tente novamente.');
          } finally {
            setPending(false);
          }
        }}
        className={BTN}
      >
        {pending ? '…' : key ? 'Ocultar' : 'Revelar chave PIX'}
      </button>
      {key && <code className="max-w-md truncate rounded bg-muted px-2 py-1 text-xs">{key}</code>}
      {error && <span className="text-xs text-muted-foreground">{error}</span>}
    </span>
  );
}

/** Transições de comissão: aprovar/cancelar/reverter (spec §27). */
export function CommissionTransitionButtons({
  commissionId,
  status,
}: {
  commissionId: string;
  status: string;
}) {
  const { pending, message, run } = useAdminAction();
  const transitions: Array<{
    key: 'approved' | 'canceled' | 'reversed';
    label: string;
    allowed: string[];
  }> = [
    { key: 'approved', label: 'Aprovar', allowed: ['PENDING', 'REVERSED'] },
    { key: 'canceled', label: 'Cancelar', allowed: ['PENDING', 'AVAILABLE'] },
    { key: 'reversed', label: 'Reverter', allowed: ['PENDING', 'AVAILABLE'] },
  ];
  return (
    <span className="flex flex-wrap items-center gap-2">
      {transitions
        .filter((t) => t.allowed.includes(status))
        .map((t) => (
          <button
            key={t.key}
            type="button"
            disabled={pending}
            onClick={() =>
              run(`/api/admin/commissions/${commissionId}`, {
                method: 'PATCH',
                body: JSON.stringify({ transition: t.key }),
              })
            }
            className={BTN}
          >
            {t.label}
          </button>
        ))}
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/** Pagamento externo do saque: comprovante/referência + notas (spec §28). */
export function PayoutPayForm({ payoutId }: { payoutId: string }) {
  const { pending, message, run } = useAdminAction();
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  return (
    <span className="flex flex-wrap items-center gap-2">
      <input
        type="text"
        value={reference}
        onChange={(event) => setReference(event.target.value)}
        placeholder="Comprovante/referência"
        aria-label="Comprovante/referência do pagamento"
        className="h-8 w-40 rounded-lg border border-border bg-background px-2 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      />
      <input
        type="text"
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        placeholder="Notas (opcional)"
        aria-label="Notas do pagamento"
        className="h-8 w-32 rounded-lg border border-border bg-background px-2 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      />
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          run(`/api/admin/payouts/${payoutId}/pay`, {
            method: 'POST',
            body: JSON.stringify({
              externalReference: reference || undefined,
              notes: notes || undefined,
            }),
          })
        }
        className={BTN}
      >
        {pending ? '…' : 'Marcar como pago'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/** Cancelamento administrativo de saque em análise. */
export function PayoutCancelButton({ payoutId }: { payoutId: string }) {
  const { pending, message, run } = useAdminAction();
  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => run(`/api/admin/payouts/${payoutId}/cancel`, { method: 'POST', body: '{}' })}
        className={BTN}
      >
        {pending ? '…' : 'Cancelar saque'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/** Formulário de criação de plano (preço em CENTAVOS — spec §26). */
export function CreatePlanForm() {
  const { pending, message, run } = useAdminAction();
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-2xl border border-border/60 bg-card/60 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void run('/api/admin/plans', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(data)),
        });
        event.currentTarget.reset();
      }}
    >
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">Código</span>
        <input
          name="code"
          required
          placeholder="PREMIUM"
          className="h-9 w-32 rounded-lg border border-border bg-background px-2 text-sm uppercase outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">Nome</span>
        <input
          name="name"
          required
          placeholder="Premium"
          className="h-9 w-40 rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">Preço (centavos)</span>
        <input
          name="priceCents"
          required
          type="number"
          min={100}
          placeholder="49900"
          className="h-9 w-32 rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">Limite usuários</span>
        <input
          name="users"
          type="number"
          min={0}
          defaultValue={2}
          className="h-9 w-24 rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">Mensagens/mês</span>
        <input
          name="messagesPerMonth"
          type="number"
          min={0}
          defaultValue={2000}
          className="h-9 w-28 rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="h-9 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
      >
        {pending ? 'Criando…' : 'Criar plano'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </form>
  );
}

/** Toggle de ativo + preço para plano existente (nunca mexe em assinaturas). */
export function PlanRowActions({
  planId,
  active,
  activeSubscriptions,
}: {
  planId: string;
  active: boolean;
  /** Assinaturas do plano que ainda dão acesso (confirmar antes de cortar). */
  activeSubscriptions: number;
}) {
  const { pending, message, run } = useAdminAction();
  // Desativar com assinaturas ativas exige confirmação explícita (o corte
  // é imediato e cancela na Stripe) — segundo clique confirma, ou "Voltar".
  const [confirming, setConfirming] = useState(false);

  if (active) {
    const needsConfirmation = activeSubscriptions > 0 && !confirming;
    return (
      <span className="flex items-center gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            if (needsConfirmation) {
              setConfirming(true);
              return;
            }
            setConfirming(false);
            run(`/api/admin/plans/${planId}`, {
              method: 'PATCH',
              body: JSON.stringify({ active: false }),
            });
          }}
          className={cn(
            BTN,
            confirming && 'border-rose-500/60 bg-rose-500/10 text-rose-600 hover:bg-rose-500/15',
          )}
        >
          {pending
            ? '…'
            : confirming
              ? `Confirmar — cancela ${activeSubscriptions} assinatura${activeSubscriptions === 1 ? '' : 's'}`
              : 'Desativar'}
        </button>
        {confirming && (
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirming(false)}
            className={BTN}
          >
            Voltar
          </button>
        )}
        {message && <span className="text-xs text-muted-foreground">{message}</span>}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          run(`/api/admin/plans/${planId}`, {
            method: 'PATCH',
            body: JSON.stringify({ active: true }),
          })
        }
        className={BTN}
      >
        {pending ? '…' : 'Ativar'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/** Torna um usuário afiliado (spec §29). */
export function CreateAffiliateForm() {
  const { pending, message, run } = useAdminAction();
  return (
    <form
      className="flex items-end gap-2 rounded-2xl border border-border/60 bg-card/60 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const userId = String(data.get('userId') ?? '').trim();
        if (!userId) return;
        void run('/api/admin/affiliates', { method: 'POST', body: JSON.stringify({ userId }) });
        event.currentTarget.reset();
      }}
    >
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">ID do usuário</span>
        <input
          name="userId"
          required
          placeholder="uuid do usuário"
          className="h-9 w-80 rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="h-9 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
      >
        {pending ? 'Criando…' : 'Criar afiliado'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </form>
  );
}

/** Configurações do programa de afiliados (spec §33). */
export function AffiliateSettingsForm({
  defaults,
}: {
  defaults: {
    programEnabled: boolean;
    commissionAmountCents: number;
    attributionWindowDays: number;
    minimumPayoutCents: number;
    eligiblePlanCodes: string[];
  };
}) {
  const { pending, message, run } = useAdminAction();
  return (
    <form
      className="space-y-3 rounded-2xl border border-border/60 bg-card/60 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void run('/api/admin/settings', {
          method: 'PATCH',
          body: JSON.stringify({
            programEnabled: data.get('programEnabled') === 'on',
            commissionAmountCents: Number(data.get('commissionAmountCents')),
            attributionWindowDays: Number(data.get('attributionWindowDays')),
            minimumPayoutCents: Number(data.get('minimumPayoutCents')),
            eligiblePlanCodes: String(data.get('eligiblePlanCodes') ?? '')
              .split(',')
              .map((item) => item.trim().toUpperCase())
              .filter(Boolean),
          }),
        });
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="programEnabled" defaultChecked={defaults.programEnabled} />
        Programa de afiliados habilitado
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-xs">
          <span className="mb-1 block text-muted-foreground">
            Comissão por conversão (centavos)
          </span>
          <input
            name="commissionAmountCents"
            type="number"
            min={100}
            defaultValue={defaults.commissionAmountCents}
            className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </label>
        <label className="text-xs">
          <span className="mb-1 block text-muted-foreground">Janela de atribuição (dias)</span>
          <input
            name="attributionWindowDays"
            type="number"
            min={1}
            max={365}
            defaultValue={defaults.attributionWindowDays}
            className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </label>
        <label className="text-xs">
          <span className="mb-1 block text-muted-foreground">Saque mínimo (centavos)</span>
          <input
            name="minimumPayoutCents"
            type="number"
            min={100}
            defaultValue={defaults.minimumPayoutCents}
            className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </label>
      </div>
      <label className="block text-xs">
        <span className="mb-1 block text-muted-foreground">
          Planos elegíveis (códigos separados por vírgula)
        </span>
        <input
          name="eligiblePlanCodes"
          defaultValue={defaults.eligiblePlanCodes.join(', ')}
          className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={pending}
          className="h-9 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
        >
          {pending ? 'Salvando…' : 'Salvar configurações'}
        </button>
        {message && <span className="text-xs text-muted-foreground">{message}</span>}
      </div>
    </form>
  );
}

/** Banner inline do estado das server actions da FAQ de suporte. */
function SupportFaqStateMessage({ state }: { state: SupportFaqAdminState }) {
  if (!state?.message) return null;
  return (
    <span className="text-xs text-muted-foreground" role="status">
      {state.message}
    </span>
  );
}

const SUPPORT_FAQ_INPUT = cn(
  'w-full rounded-lg border border-border bg-background px-2 text-sm outline-none',
  'focus-visible:ring-3 focus-visible:ring-ring/50',
);

/** Formulário de criação de item da FAQ de suporte do SaaS (/admin/faq). */
export function CreateSupportFaqForm() {
  const [state, formAction, pending] = useActionState<SupportFaqAdminState, FormData>(
    createSupportFaqAction,
    {},
  );
  return (
    <form
      action={formAction}
      className="space-y-3 rounded-2xl border border-border/60 bg-card/60 p-4"
    >
      <p className="text-sm font-medium">Adicionar pergunta frequente</p>
      <label className="block text-xs">
        <span className="mb-1 block text-muted-foreground">Pergunta (3–300 caracteres)</span>
        <textarea
          name="question"
          required
          minLength={3}
          maxLength={300}
          rows={1}
          placeholder="Ex.: Como funciona o teste grátis?"
          className={SUPPORT_FAQ_INPUT}
        />
      </label>
      <label className="block text-xs">
        <span className="mb-1 block text-muted-foreground">Resposta (3–2000 caracteres)</span>
        <textarea
          name="answer"
          required
          minLength={3}
          maxLength={2000}
          rows={3}
          placeholder="A resposta que a IA de suporte vai usar no chat do painel."
          className={SUPPORT_FAQ_INPUT}
        />
      </label>
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={pending}
          className="h-9 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground outline-none transition-colors hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
        >
          {pending ? 'Criando…' : 'Adicionar FAQ'}
        </button>
        <SupportFaqStateMessage state={state} />
      </div>
    </form>
  );
}

/**
 * Ações por linha da FAQ de suporte: editar pergunta/resposta, ativar/
 * desativar e excluir (com confirmação em dois cliques, como o cancelar
 * assinatura). Tudo via server actions — a permissão é revalidada no
 * servidor em cada uma.
 */
export function SupportFaqRowActions({
  faqId,
  active,
  question,
  answer,
}: {
  faqId: string;
  active: boolean;
  question: string;
  answer: string;
}) {
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [toggleState, toggleAction, togglePending] = useActionState<SupportFaqAdminState, FormData>(
    toggleSupportFaqActiveAction,
    {},
  );
  const [updateState, updateAction, updatePending] = useActionState<SupportFaqAdminState, FormData>(
    updateSupportFaqAction,
    {},
  );
  const [deleteState, deleteAction, deletePending] = useActionState<SupportFaqAdminState, FormData>(
    deleteSupportFaqAction,
    {},
  );
  const pending = togglePending || updatePending || deletePending;

  if (editing) {
    return (
      <form action={updateAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="id" value={faqId} />
        <label className="text-xs">
          <span className="mb-1 block text-muted-foreground">Pergunta</span>
          <textarea
            name="question"
            required
            minLength={3}
            maxLength={300}
            rows={1}
            defaultValue={question}
            className={cn(SUPPORT_FAQ_INPUT, 'h-9 w-64')}
          />
        </label>
        <label className="text-xs">
          <span className="mb-1 block text-muted-foreground">Resposta</span>
          <textarea
            name="answer"
            required
            minLength={3}
            maxLength={2000}
            rows={2}
            defaultValue={answer}
            className={cn(SUPPORT_FAQ_INPUT, 'w-64')}
          />
        </label>
        <button type="submit" disabled={pending} className={BTN}>
          {pending ? '…' : 'Salvar'}
        </button>
        <button type="button" disabled={pending} onClick={() => setEditing(false)} className={BTN}>
          Cancelar
        </button>
        <SupportFaqStateMessage state={updateState} />
      </form>
    );
  }

  return (
    <span className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={pending} onClick={() => setEditing(true)} className={BTN}>
        Editar
      </button>
      <form action={toggleAction}>
        <input type="hidden" name="id" value={faqId} />
        <input type="hidden" name="active" value={active ? 'false' : 'true'} />
        <button type="submit" disabled={pending} className={BTN}>
          {pending ? '…' : active ? 'Desativar' : 'Ativar'}
        </button>
      </form>
      {confirmingDelete ? (
        <form action={deleteAction} className="flex items-center gap-2">
          <input type="hidden" name="id" value={faqId} />
          <button
            type="submit"
            disabled={pending}
            className={cn(
              BTN,
              'border-rose-500/60 bg-rose-500/10 text-rose-600 hover:bg-rose-500/15',
            )}
          >
            {pending ? '…' : 'Confirmar exclusão'}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirmingDelete(false)}
            className={BTN}
          >
            Voltar
          </button>
        </form>
      ) : (
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirmingDelete(true)}
          className={BTN}
        >
          Excluir
        </button>
      )}
      <SupportFaqStateMessage state={toggleState} />
      <SupportFaqStateMessage state={deleteState} />
    </span>
  );
}
