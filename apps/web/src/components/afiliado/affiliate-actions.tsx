'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { cn } from '@smartatende/ui';

/**
 * Ações do painel do afiliado (mutations via API — toda regra financeira
 * e de autorização é aplicada no BACKEND; estes são apenas gatilhos).
 * Feedback inline (sem sistema de toast no projeto) + refresh do router.
 */

function useAffiliateAction() {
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
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        if (!response.ok) {
          setMessage(body.error ?? 'Não foi possível concluir a ação.');
          return;
        }
        setMessage('Ação concluída.');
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

/** Botão "copiar" do link de indicação (spec §6). */
export function CopyLinkButton({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard indisponível (ex.: contexto sem HTTPS): mostra o link selecionável.
      window.prompt('Copie o link:', link);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      className={cn(
        'rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground outline-none transition-colors',
        'hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50',
      )}
    >
      {copied ? 'Copiado!' : 'Copiar link'}
    </button>
  );
}

/** Usuário do painel torna-se afiliado (idempotente no servidor). */
export function JoinAffiliateButton() {
  const { pending, message, run } = useAffiliateAction();
  return (
    <span className="flex flex-col items-start gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => run('/api/affiliate/join', { method: 'POST' })}
        className={cn(
          'rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground outline-none transition-colors',
          'hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
        )}
      >
        {pending ? 'Gerando seu código…' : 'Quero ser afiliado'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/**
 * Solicitação de saque (spec §27): o valor é calculado NO BACKEND — o
 * cliente não informa montante; o saldo exibido é apenas informativo.
 */
export function PayoutRequestForm({ balanceCents }: { balanceCents: number }) {
  const { pending, message, run } = useAffiliateAction();
  return (
    <span className="flex flex-col items-start gap-2">
      <button
        type="button"
        disabled={pending || balanceCents <= 0}
        onClick={() => run('/api/affiliate/payouts', { method: 'POST' })}
        className={BTN}
      >
        {pending ? '…' : 'Solicitar saque do saldo total'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

/** Afiliado cancela o próprio saque ainda em análise. */
export function AffiliatePayoutCancelButton({ payoutId }: { payoutId: string }) {
  const { pending, message, run } = useAffiliateAction();
  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => run(`/api/affiliate/payouts/${payoutId}/cancel`, { method: 'POST' })}
        className={BTN}
      >
        {pending ? '…' : 'Cancelar solicitação'}
      </button>
      {message && <span className="text-xs text-muted-foreground">{message}</span>}
    </span>
  );
}

const PIX_PLACEHOLDERS: Record<string, string> = {
  CPF: '000.000.000-00',
  CNPJ: '00.000.000/0000-00',
  EMAIL: 'voce@email.com',
  PHONE: 'DDD + número (só dígitos)',
  RANDOM: 'chave aleatória (UUID)',
};

/**
 * Cadastro da chave PIX (spec §24): máscaras exibidas por tipo; a
 * validação/criptografia acontece SEMPRE no backend — o client nunca
 * salva nem vê a chave viva depois de gravada.
 */
export function PixKeyForm({
  currentType,
  currentMasked,
}: {
  currentType: string | null;
  currentMasked: string | null;
}) {
  const { pending, message, run } = useAffiliateAction();
  const [type, setType] = useState(currentType ?? 'CPF');

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        run('/api/affiliate/pix', {
          method: 'PATCH',
          body: JSON.stringify({ type: data.get('type'), value: data.get('value') }),
        });
      }}
    >
      {currentMasked && (
        <p className="text-xs text-muted-foreground">
          Chave atual: <span className="font-medium">{currentMasked}</span> — por segurança, a chave
          completa só é exibida para o administrador no momento do pagamento.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select
          name="type"
          value={type}
          onChange={(event) => setType(event.target.value)}
          className="h-9 rounded-lg border border-border bg-background px-2 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {Object.keys(PIX_PLACEHOLDERS).map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <input
          name="value"
          required
          placeholder={PIX_PLACEHOLDERS[type]}
          className="h-9 w-full max-w-xs rounded-lg border border-border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <button type="submit" disabled={pending} className={BTN}>
          {pending ? '…' : 'Salvar chave'}
        </button>
      </div>
      {message && <span className="block text-xs text-muted-foreground">{message}</span>}
    </form>
  );
}
