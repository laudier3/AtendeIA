'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { ExternalLink, Loader2 } from 'lucide-react';

import { Button } from '@smartatende/ui';
import { saveCompanyInfoAction, type CompanyInfoState } from '@/app/actions/company';
import { Banner } from '@/components/auth/fields';
import type { CompanyInfoInput } from '@/lib/ai/company-info-core';

const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border bg-input/40 px-3 py-2 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-3 focus:ring-ring/30';

/**
 * Formulário "dados da empresa" da IA (Fase 9): 5 campos institucionais.
 * Serviços saíram deste formulário na Fase 12 — o catálogo central
 * (/painel/agenda/servicos) é a fonte da verdade e este form faz o link
 * para ele (o replace completo daqui destruiria vínculos de profissionais
 * e o histórico de agendamentos). Trechos longos são truncados pela IA em
 * 500 caracteres — aviso honesto no formulário.
 */
export function CompanyInfoForm({ initial }: { initial: CompanyInfoInput }) {
  const [state, action, isPending] = useActionState<CompanyInfoState, FormData>(
    saveCompanyInfoAction,
    {},
  );

  return (
    <form action={action} noValidate className="space-y-6">
      {state.message ? (
        <Banner tone={state.ok ? 'success' : 'destructive'}>{state.message}</Banner>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <label className="lg:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-foreground">Sobre a empresa</span>
          <textarea
            name="about"
            defaultValue={initial.about}
            rows={4}
            maxLength={2000}
            placeholder="História, diferenciais, o que a empresa faz…"
            className={TEXTAREA_CLASS}
          />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">Endereço</span>
          <textarea
            name="address"
            defaultValue={initial.address}
            rows={2}
            maxLength={300}
            placeholder="Rua, número, bairro, cidade…"
            className={TEXTAREA_CLASS}
          />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">Contato</span>
          <textarea
            name="contact"
            defaultValue={initial.contact}
            rows={2}
            maxLength={300}
            placeholder="Telefone, e-mail, redes sociais…"
            className={TEXTAREA_CLASS}
          />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">
            Horário de atendimento
          </span>
          <textarea
            name="workingHours"
            defaultValue={initial.workingHours}
            rows={2}
            maxLength={300}
            placeholder="Segunda a sexta, 8h às 18h…"
            className={TEXTAREA_CLASS}
          />
        </label>

        <label>
          <span className="mb-1.5 block text-sm font-medium text-foreground">
            Formas de pagamento
          </span>
          <textarea
            name="paymentMethods"
            defaultValue={initial.paymentMethods}
            rows={2}
            maxLength={500}
            placeholder="Pix, cartão, dinheiro, parcelamento…"
            className={TEXTAREA_CLASS}
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card/40 p-4">
        <div>
          <p className="text-sm font-medium text-foreground">Serviços e procedimentos</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            O catálogo de serviços agora é central: preços, categorias, procedimentos por
            profissional e itens de venda.
          </p>
        </div>
        <Link
          href="/painel/agenda/servicos"
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input px-3 text-sm font-medium text-foreground transition-colors hover:bg-accent"
        >
          Abrir catálogo de serviços
          <ExternalLink data-icon="inline-end" className="size-4" aria-hidden="true" />
        </Link>
      </div>

      <p className="text-xs text-muted-foreground">
        A IA resume trechos longos (limite de 500 caracteres por informação) — escreva de forma
        objetiva para o melhor atendimento.
      </p>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />
              Salvando…
            </>
          ) : (
            'Salvar dados da empresa'
          )}
        </Button>
      </div>
    </form>
  );
}
